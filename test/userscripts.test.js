import { expect, test } from "bun:test";

// Run a userscript against a fake page and return its tools by name.
async function load(file, { routes, scripts = [], DOMParser }) {
  const tools = {};
  const requests = [];
  const fetch = async (path, init = {}) => {
    requests.push({ path, ...init });
    const [status, body] = routes(path, init, requests);
    return { ok: status < 400, status, json: async () => body, text: async () => body };
  };
  const document = { scripts, modelContext: { registerTool: (tool) => { tools[tool.name] = tool; } } };
  const source = await Bun.file(new URL(`../scripts/${file}`, import.meta.url)).text();
  new Function("document", "fetch", "DOMParser", source)(document, fetch, DOMParser);
  return { tools, requests };
}

const sisu = (path) => {
  if (path === "/ori/preauth") return [200, { authToken: "t" }];
  if (path === "/ori/api/my-attainments")
    return [200, [
      { type: "CourseUnitAttainment", courseUnitId: "cu", gradeScaleId: "s", gradeId: 2, credits: 5, state: "ATTAINED",
        attainmentDate: "2026-05-01", primary: true, personId: "SECRET", personStudentNumber: "SECRET",
        personLastName: "SECRET", acceptorPersons: [{ personId: "SECRET" }] },
      { type: "AssessmentItemAttainment", courseUnitId: "cu", attainmentDate: "2026-04-01" },
    ]];
  if (path.startsWith("/kori/api/course-units?")) return [200, [{ id: "cu", code: "CS-1", name: { en: "Course", fi: "Kurssi" } }]];
  if (path === "/kori/api/grade-scales") return [200, [{ id: "s", grades: [{ localId: 2, abbreviation: { en: "2" } }] }]];
  return [404, {}];
};

test("sisu attainments get names and grades, and leave out personal identifiers", async () => {
  const { tools } = await load("sisu.user.js", { routes: sisu });
  const result = await tools.sisu_get_attainments.execute({ language: "fi" });
  expect(result.attainments).toHaveLength(1);
  expect(result.attainments[0]).toMatchObject({ code: "CS-1", name: "Kurssi", grade: "2", credits: 5 });
  expect(JSON.stringify(result)).not.toContain("SECRET");
});

test("sisu renews an expired token once, and says when nobody is signed in", async () => {
  let expired = true;
  const { tools, requests } = await load("sisu.user.js", {
    routes: (path) => {
      if (path === "/ori/api/my-attainments" && expired) { expired = false; return [419, {}]; }
      return sisu(path);
    },
  });
  await tools.sisu_get_attainments.execute({});
  expect(requests.filter((r) => r.path === "/ori/preauth")).toHaveLength(2);

  const signedOut = await load("sisu.user.js", { routes: () => [401, {}] });
  expect((await signedOut.tools.sisu_get_enrolments.execute({})).error).toContain("Not signed in");
});

test("k-ruoka sends the page's build number and separates offers from the normal price", async () => {
  const { tools, requests } = await load("k-ruoka.user.js", {
    scripts: [{ src: "https://www.k-ruoka.fi/assets/b-123/bundle.js" }],
    routes: () => [200, { totalHits: 1, result: [{ type: "product", product: {
      ean: "1", localizedName: { finnish: "Kaurajuoma" }, availability: { store: true, web: false },
      mobilescan: { pricing: { normal: { price: 1.89, unit: "kpl" }, batch: { price: 3.5, unit: "kpl", amount: 2 } } },
    } }] }],
  });
  const { products } = await tools.kruoka_search_products.execute({ query: "kaura juoma", storeId: "N137" });
  expect(requests[0].headers["X-K-Build-Number"]).toBe("123");
  expect(requests[0].path).toContain("/kaura%20juoma?storeId=N137&offset=0&limit=10");
  expect(products[0]).toMatchObject({ inStore: true, online: false, price: { price: 1.89 }, offers: [{ kind: "batch", price: 3.5, amount: 2 }] });
});

test("tori parses dehydrated search data and maps region/filter names", async () => {
  const payload = {
    queries: [
      { queryKey: ["navigation-categories"], state: { data: [] } },
      {
        queryKey: [{ scope: "search", searchKey: "SEARCH_ID_BAP_COMMON" }],
        state: {
          data: {
            metadata: { result_size: { match_count: 1 }, paging: { current: 1, last: 1 } },
            docs: [{
              ad_id: 51630470, heading: "iPhone 16 Pro", price: { amount: 630, currency_code: "EUR" },
              location: "Niittykumpu, Espoo", brand: "Apple", flags: ["private"], trade_type: "Myydään",
              labels: [{ text: "Yksityinen" }], timestamp: 1798374648000,
              canonical_url: "https://www.tori.fi/recommerce/forsale/item/51630470",
            }],
          },
        },
      },
    ],
  };
  const b64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
  const searchHtml = `<script type="application/json">${b64}</script>`;
  const { tools, requests } = await load("tori.user.js", {
    routes: (path) => [200, path],
  });
  const bad = await tools.tori_search_listings.execute({ query: "iphone", location: "Narnia" });
  expect(bad.error).toContain("Unknown location");

  const tori = await load("tori.user.js", {
    routes: () => [200, searchHtml],
  });
  const result = await tori.tools.tori_search_listings.execute({
    query: "iphone", location: "Uusimaa", condition: "good", priceFrom: 100, priceTo: 700,
  });
  expect(result.listings[0]).toMatchObject({ adId: "51630470", price: 630, sellerType: "private" });
  expect(requests).toHaveLength(0);
});

test("tori listing parses static router hydration data", async () => {
  const hydration = {
    loaderData: {
      "item-recommerce": {
        title: "iPhone 16 Pro",
        price: 630,
        adViewTypeLabel: "Myydään",
        disposed: false,
        description: "Full description here",
        category: { value: "Matkapuhelimet", parent: { value: "Puhelimet" } },
        extras: [{ id: "condition", label: "Kunto", value: "Hyvä" }],
        location: { postalCode: "02200", postalName: "Espoo, Niittykumpu, Uusimaa" },
      },
    },
  };
  const escaped = JSON.stringify(JSON.stringify(hydration));
  const html = `<script>window.__staticRouterHydrationData = JSON.parse(${escaped});</script>`;
  const { tools } = await load("tori.user.js", { routes: () => [200, html] });
  const item = await tools.tori_get_listing.execute({ adId: "51630470" });
  expect(item).toMatchObject({
    adId: "51630470",
    price: 630,
    available: true,
    description: "Full description here",
    attributes: { Kunto: "Hyvä" },
    postalCode: "02200",
    location: "Espoo, Niittykumpu, Uusimaa",
    category: "Puhelimet > Matkapuhelimet",
  });
});

test("verkkokauppa searches outlet items and combines product availability", async () => {
  const { tools, requests } = await load("verkkokauppa.user.js", {
    routes: (path) => {
      if (path.includes("/search?")) {
        return [200, {
          totalItems: 1, pageNo: 0, numPages: 1,
          products: [{
            pid: 1011470, name: { fi: "iPhone 17 Pro" }, brand: { name: "Apple" },
            price: { current: 1299, original: 1299 }, eans: ["0195950627176"], warranty: 12,
            href: { fi: "/fi/product/1011470" },
            customerReturnsInfo: { id: 1807412, condition: "B", price_with_tax: 1195, warranty: 10, product_extra_info: "" },
            articles: [{ type: 1, externalId: "1011470-B", price: { current: 1195 }, href: { fi: "/fi/product/1011470?article=1011470-B" } }],
          }],
        }];
      }
      if (path.includes("/products/1011470")) {
        return [200, [{ pid: 1011470, name: { fi: "iPhone 17 Pro" }, price: { current: 1299 }, href: { fi: "/fi/product/1011470" } }]];
      }
      if (path.includes("/api/v6/availability?pids=1011470")) {
        return [200, [{
          status: { og: "available for order" },
          stocks: {
            shipment: { isAvailable: false, isPurchasable: true, stock: 0 },
            pickup: {
              js: { isAvailable: false, stock: 0 },
              pir: { isAvailable: true, stock: 5, minEstimate: "PT5M", maxEstimate: "PT25M" },
              pir_lokerikkonouto: { isAvailable: true, stock: 5 },
            },
          },
        }]];
      }
      return [404, {}];
    },
  });
  const search = await tools.verkkokauppa_search_products.execute({ query: "iphone", outlet: true });
  expect(requests[0].path).toContain("isCustomerReturn=true");
  expect(search.products[0].outlet).toMatchObject({ outletId: 1807412, condition: "B", price: 1195 });

  const prod = await tools.verkkokauppa_get_product.execute({ pid: 1011470 });
  expect(prod.pickup.pir).toMatchObject({ store: "Pirkkala", available: true, stock: 5 });
  expect(prod.pickup.pir_lokerikkonouto).toBeUndefined();
});

test("power filters stores and outlet products", async () => {
  const { tools, requests } = await load("power.user.js", {
    routes: (path) => {
      if (path === "/api/v2/stores") {
        return [200, [
          { storeId: 4725, name: "POWER Tammisto Vantaa", city: "Vantaa", regionName: "Uusimaa", address: "Tammiston Kauppatie 7C", zipCode: "01510", workingSchedule: [{ date: "2026-12-27T00:00:00+01:00", hours: "11 - 18" }] },
          { storeId: 4738, name: "POWER Kouvola", city: "Kouvola", regionName: "Kymenlaakso", address: "Kouvolankatu 1", zipCode: "45100", workingSchedule: [] },
        ]];
      }
      if (path.startsWith("/api/v2/productlists?")) {
        return [200, {
          totalProductCount: 1, isLastPage: true,
          products: [{
            productId: 4532293, title: "iPhone 18 Pro", price: 1309.5, manufacturerName: "Apple",
            outletId: 1404988, outletProductNormalPrice: 1455, outletReason: "Pakkaus avattu",
            outletStoreId: 4725, outletStoreShort: "POWER Tammisto Vantaa",
            outletUrl: "/p-4532293/o-1404988/", url: "/p-4532293/",
          }],
        }];
      }
      return [404, {}];
    },
  });
  const stores = await tools.power_search_stores.execute({ query: "vantaa" });
  expect(stores.stores).toHaveLength(1);
  expect(stores.stores[0].storeId).toBe(4725);

  const products = await tools.power_search_products.execute({ query: "iphone", outletStoreId: 4725, sort: "price_asc" });
  expect(requests[1].path).toContain("o=true");
  expect(requests[1].path).toContain("os=4725");
  expect(requests[1].path).toContain("s=1");
  expect(products.products[0].outlet).toMatchObject({ outletId: 1404988, normalPrice: 1455, store: "POWER Tammisto Vantaa" });
});

test("gigantti searches outlet listings and selects the public Product JSON-LD offer", async () => {
  const fakeDoc = {
    body: { textContent: "237 tuotetta" },
    querySelectorAll(selector) {
      if (selector === '[data-testid="product-card"]') {
        return [{
          textContent: "ASUS V16 Outlet-hinta 1\u202f248\u00a0€ Hinta uutena 1\u202f849\u00a0€ Uudenveroinen - ei alkuperäistä pakkausta",
          querySelector: (s) => s.includes('a[href^="/product/"]')
            ? { getAttribute: () => "/product/outlet/asus-v16/994579", textContent: 'ASUS V16 16" pelikannettava' }
            : null,
          querySelectorAll: () => [],
        }];
      }
      if (selector === 'script[type="application/ld+json"]') {
        return [{
          textContent: JSON.stringify({
            "@type": "Product",
            sku: "994579",
            name: 'ASUS V16 16" pelikannettava',
            brand: { name: "ASUS" },
            itemCondition: "https://schema.org/UsedCondition",
            description: "Asiakaspalautus.",
            url: "https://www.gigantti.fi/product/outlet/asus-v16/994579",
            offers: [
              { price: "994.42", priceCurrency: "EUR", eligibleCustomerType: { "@id": "https://schema.org/Business" } },
              { price: "1248", priceCurrency: "EUR", availability: "https://schema.org/InStock", eligibleCustomerType: { "@id": "https://schema.org/Public" } },
            ],
          }),
        }];
      }
      if (selector === "span.inc-vat") {
        return [{ textContent: "1\u202f248\u00a0€" }, { textContent: "Hinta uutena 1\u202f849\u00a0€" }];
      }
      if (selector === "dl dt") {
        return [{ textContent: "Korkeus (cm)", nextElementSibling: { tagName: "DD", textContent: "1.8" } }];
      }
      return [];
    },
    querySelector(selector) {
      if (selector === '[role="tabpanel"]') return { textContent: "Nouda myymälästä 4 myymälässä" };
      return null;
    },
  };
  class FakeDOMParser {
    parseFromString() {
      return fakeDoc;
    }
  }
  const { tools, requests } = await load("gigantti.user.js", {
    DOMParser: FakeDOMParser,
    routes: () => [200, "<html></html>"],
  });
  const outlet = await tools.gigantti_search_outlet.execute({
    condition: "Uudenveroinen - ei alkuperäistä pakkausta",
    sort: "price-asc",
    page: 2,
  });
  expect(requests[0].path).toContain("/outlet/page-2?");
  expect(requests[0].path).toContain("sortby=price-asc");
  expect(requests[0].path).toContain("1%7CbItem.bGradeTitle%5B%5D=");
  expect(outlet.totalEstimate).toBe(237);
  expect(outlet.products[0]).toMatchObject({
    sku: "994579",
    price: 1248,
    normalPrice: 1849,
    isOutlet: true,
    condition: "Uudenveroinen - ei alkuperäistä pakkausta",
  });

  const detail = await tools.gigantti_get_product.execute({ url: "/product/outlet/asus-v16/994579" });
  expect(detail).toMatchObject({
    sku: "994579",
    price: 1248,
    normalPrice: 1849,
    pickupStoreCount: 4,
    specs: { "Korkeus (cm)": "1.8" },
  });

  const badUrl = await tools.gigantti_get_product.execute({ url: "https://example.com/product/123" });
  expect(badUrl.error).toContain("www.gigantti.fi/product/");
});
