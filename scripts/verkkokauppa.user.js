// ==UserScript==
// @name         WebMCP for Verkkokauppa.com
// @namespace    https://github.com/Jaakkonen/webmcp-userscripts
// @version      0.1.0
// @description  Read-only WebMCP tools for Verkkokauppa.com: search products and outlet returns, inspect product details with store stock, and inspect outlet items.
// @license      MIT
// @match        https://www.verkkokauppa.com/*
// @updateURL    https://raw.githubusercontent.com/Jaakkonen/webmcp-userscripts/main/scripts/verkkokauppa.user.js
// @downloadURL  https://raw.githubusercontent.com/Jaakkonen/webmcp-userscripts/main/scripts/verkkokauppa.user.js
// @grant        none
// @noframes
// ==/UserScript==

(() => {
  "use strict";
  const context = document.modelContext;
  if (!context?.registerTool) {
    console.warn("[WebMCP for Verkkokauppa.com] this browser has no document.modelContext");
    return;
  }

  const WEB_API = "https://web-api.service.verkkokauppa.com";
  const AVAIL_API = "https://api.verkkokauppa.com/api/v6/availability";
  const STORE_NAMES = {
    js: "Helsinki (Jätkäsaari)",
    js_lokerikkonouto: "Helsinki (Jätkäsaari locker)",
    oul: "Oulu",
    oul_lokerikkonouto: "Oulu (locker)",
    pir: "Pirkkala",
    pir_lokerikkonouto: "Pirkkala (locker)",
    rai: "Raisio",
    rai_lokerikkonouto: "Raisio (locker)",
    pak: "Vantaa (noutovarasto)",
  };

  async function getJson(url) {
    const response = await fetch(url, { headers: { Accept: "application/json" } });
    if (response.status === 404) throw new Error("Not found on Verkkokauppa.com.");
    if (response.status === 403 || response.status === 429) {
      throw new Error("Verkkokauppa.com refused the request. Open its browser tab and complete any check shown there.");
    }
    if (!response.ok) throw new Error(`Verkkokauppa.com answered HTTP ${response.status}`);
    return response.json();
  }

  const pickLang = (value, lang) =>
    value && typeof value === "object"
      ? (value[lang] ?? value.fi ?? value.en ?? value.sv ?? null)
      : (value ?? null);

  const absUrl = (href) =>
    href ? (href.startsWith("http") ? href : `https://www.verkkokauppa.com${href}`) : null;

  const formatOutlet = (info) =>
    info && {
      outletId: info.id,
      condition: info.condition ?? null,
      price: info.price_with_tax ?? null,
      warrantyMonths: info.warranty ?? null,
      extraInfo: info.product_extra_info || null,
      manufacturersCode: info.manufacturers_code ?? null,
    };

  const tools = [
    {
      name: "verkkokauppa_search_products",
      description:
        "Search Verkkokauppa.com products or Outlet (customer-return) listings. Prices are in euros. Set outlet=true to search only Outlet items with condition grades and outletIds.",
      properties: {
        query: { type: "string", minLength: 1, description: "Search words, e.g. iphone, rtx 5080, espresso." },
        outlet: { type: "boolean", description: "Only search Outlet / customer-return items. Default false." },
        sort: {
          type: "string",
          enum: ["popularity:desc", "price:asc", "price:desc", "discountPercentage:desc"],
          description: "Sort order. Default popularity:desc.",
        },
        page: { type: "integer", minimum: 1, description: "Page number (1-indexed). Default 1." },
        limit: { type: "integer", minimum: 1, maximum: 48, description: "Results per page. Default 10." },
        lang: { type: "string", enum: ["fi", "en", "sv"], description: "Language. Default fi." },
      },
      required: ["query"],
      async execute({ query, outlet = false, sort = "popularity:desc", page = 1, limit = 10, lang = "fi" }) {
        const params = new URLSearchParams({
          pageNo: String(page - 1),
          pageSize: String(limit),
          sort,
          lang,
          query,
        });
        if (outlet) params.set("isCustomerReturn", "true");
        const data = await getJson(`${WEB_API}/search?${params.toString()}`);
        return {
          totalItems: data.totalItems ?? 0,
          page: (data.pageNo ?? 0) + 1,
          numPages: data.numPages ?? 0,
          products: (data.products ?? []).map((p) => {
            const outletArticles = (p.articles ?? [])
              .filter((a) => a.type === 1)
              .map((a) => ({
                externalId: a.externalId,
                price: a.price?.current ?? null,
                url: absUrl(pickLang(a.href, lang)),
              }));
            return {
              pid: p.pid,
              name: pickLang(p.name, lang),
              brand: p.brand?.name ?? null,
              price: p.price?.current ?? null,
              originalPrice: p.price?.original ?? null,
              discountPercentage: p.price?.discountPercentage ?? null,
              eans: p.eans ?? [],
              warrantyMonths: p.warranty ?? null,
              url: absUrl(pickLang(p.href, lang)),
              ...(p.customerReturnsInfo && { outlet: formatOutlet(p.customerReturnsInfo) }),
              ...(outletArticles.length > 0 && { outletAlternatives: outletArticles }),
            };
          }),
        };
      },
    },
    {
      name: "verkkokauppa_get_product",
      description:
        "Get details and live online + per-store pickup availability for a Verkkokauppa.com product by pid.",
      properties: {
        pid: { type: "integer", minimum: 1, description: "Product ID (pid) from verkkokauppa_search_products." },
        lang: { type: "string", enum: ["fi", "en", "sv"], description: "Language. Default fi." },
      },
      required: ["pid"],
      async execute({ pid, lang = "fi" }) {
        const [products, availabilities] = await Promise.all([
          getJson(`${WEB_API}/products/${pid}`),
          getJson(`${AVAIL_API}?pids=${pid}`).catch(() => []),
        ]);
        const p = Array.isArray(products) ? products[0] : products;
        if (!p) throw new Error(`Product ${pid} not found.`);
        const avail = Array.isArray(availabilities) ? availabilities[0] : null;
        const pickup = avail?.stocks?.pickup
          ? Object.fromEntries(
              Object.entries(avail.stocks.pickup)
                .filter(([code]) => !code.endsWith("_lokerikkonouto"))
                .map(([code, s]) => [
                  code,
                  {
                    store: STORE_NAMES[code] ?? code,
                    available: Boolean(s.isAvailable),
                    stock: s.stock ?? null,
                    minEstimate: s.minEstimate ?? null,
                    maxEstimate: s.maxEstimate ?? null,
                  },
                ]),
            )
          : null;
        return {
          pid: p.pid,
          name: pickLang(p.name, lang),
          brand: p.brand?.name ?? null,
          price: p.price?.current ?? null,
          originalPrice: p.price?.original ?? null,
          discountPercentage: p.price?.discountPercentage ?? null,
          warrantyMonths: p.warranty ?? null,
          eans: p.eans ?? [],
          url: absUrl(pickLang(p.href, lang)),
          shipment: avail?.stocks?.shipment
            ? {
                available: Boolean(avail.stocks.shipment.isAvailable),
                purchasable: Boolean(avail.stocks.shipment.isPurchasable),
                stock: avail.stocks.shipment.stock ?? null,
                minEstimate: avail.stocks.shipment.minEstimate ?? null,
                maxEstimate: avail.stocks.shipment.maxEstimate ?? null,
              }
            : null,
          pickup,
          status: avail?.status?.og ?? null,
        };
      },
    },
    {
      name: "verkkokauppa_get_outlet_item",
      description:
        "Get details for one Verkkokauppa.com Outlet (customer-return) item by outletId from verkkokauppa_search_products.",
      properties: {
        outletId: { type: "integer", minimum: 1, description: "Outlet item ID (customerReturnsInfo.id)." },
        lang: { type: "string", enum: ["fi", "en", "sv"], description: "Language. Default fi." },
      },
      required: ["outletId"],
      async execute({ outletId, lang = "fi" }) {
        const item = await getJson(`${WEB_API}/outlet/${outletId}`);
        return {
          pid: item.pid,
          name: pickLang(item.name, lang),
          normalPrice: item.price?.current ?? item.price ?? null,
          warrantyMonths: item.warranty ?? null,
          outlet: formatOutlet(item.customerReturnsInfo),
          url: absUrl(pickLang(item.href, lang)),
        };
      },
    },
  ];

  for (const { properties, required = [], execute, ...tool } of tools) {
    context.registerTool({
      ...tool,
      execute: (input) => execute(input ?? {}).catch((error) => ({ error: error.message })),
      inputSchema: { type: "object", properties, required, additionalProperties: false },
      annotations: { readOnlyHint: true },
    });
  }
})();
