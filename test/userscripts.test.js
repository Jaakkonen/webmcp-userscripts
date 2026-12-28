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

test("gigantti refreshes signed Algolia key once, filters outlet products, and resolves store names", async () => {
  let keyCalls = 0;
  let searchCalls = 0;
  const { tools, requests } = await load("gigantti.user.js", {
    routes: (path, init) => {
      if (path === "/api/algolia/signed-api-key") {
        keyCalls++;
        return [200, { apiKey: `key-${keyCalls}` }];
      }
      if (path.startsWith("/api/trpc/location.getStoreFinderStores")) {
        return [200, [{ result: { data: { stores: [
          { id: "4020", displayName: "Gigantti Tampere Kaleva", address: { street: "Rieväkatu", nr: "12", zip: "33540", city: "Tampere" }, url: "/store/kaleva" },
        ] } } }]];
      }
      if (path.includes("/query")) {
        searchCalls++;
        if (searchCalls === 1) return [403, {}];
        const body = JSON.parse(init.body);
        if (body.hitsPerPage === 0) {
          return [200, { nbHits: 2, facets: { "bItem.bGradeTitle": { "Uudenveroinen - ei alkuperäistä pakkausta": 2 } } }];
        }
        return [200, {
          nbHits: 1, page: 0, nbPages: 1,
          hits: [{
            articleNumber: "994579",
            articleType: "ZHAB",
            title: 'ASUS V16 16" pelikannettava',
            brand: "Asus",
            GTIN: "1024711636060134",
            price: { amount: 1248, amountExVat: 994.42, currency: "EUR" },
            bItem: { bGrade: "B02", bGradeTitle: "Uudenveroinen - ei alkuperäistä pakkausta", bGradeDescription: "Asiakaspalautus.", aItemPrice: 1849 },
            storesWithStock: ["4020"],
            wholeSaleStock: { inStock: false, display: "0" },
            productUrl: "https://www.gigantti.fi/product/outlet/asus-v16/994579",
          }],
        }];
      }
      if (path.endsWith("/994579")) {
        return [200, {
          articleNumber: "994579",
          articleType: "ZHAB",
          title: 'ASUS V16 16" pelikannettava',
          price: { amount: 1248, currency: "EUR" },
          bItem: { bGrade: "B02", bGradeTitle: "Uudenveroinen - ei alkuperäistä pakkausta", aItemPrice: 1849 },
          storesWithStock: ["4020"],
          wholeSaleStock: { inStock: false, display: "0" },
          shortDescription: "Test desc",
          bulletPoints: ["RTX 5050"],
        }];
      }
      return [404, {}];
    },
  });

  const result = await tools.gigantti_search_products.execute({
    query: "asus",
    outlet: true,
    storeId: "4020",
    maxPrice: 1500,
    sort: "price-asc",
  });
  expect(keyCalls).toBe(2);
  const queryReq = requests.filter((r) => r.path.includes("/query")).at(-1);
  expect(queryReq.path).toContain("commerce_b2c_OCFIGIG_price-asc/query");
  expect(JSON.parse(queryReq.body).filters).toBe("articleType:ZHAB AND storesWithStock:4020 AND price.amount <= 1500");
  expect(result.products[0]).toMatchObject({
    sku: "994579",
    price: 1248,
    isOutlet: true,
    outlet: { grade: "B02", normalPrice: 1849 },
    storeIds: ["4020"],
  });

  const conds = await tools.gigantti_list_outlet_conditions.execute({});
  expect(conds.conditions[0]).toEqual({ label: "Uudenveroinen - ei alkuperäistä pakkausta", count: 2 });

  const detail = await tools.gigantti_get_product.execute({ skuOrUrl: "https://www.gigantti.fi/product/outlet/asus-v16/994579" });
  expect(detail.stores[0]).toEqual({ storeId: "4020", name: "Gigantti Tampere Kaleva" });
  expect(detail.bulletPoints).toEqual(["RTX 5050"]);

  const badSku = await tools.gigantti_get_product.execute({ skuOrUrl: "not-a-sku" });
  expect(badSku.error).toContain("numeric SKU");
});
