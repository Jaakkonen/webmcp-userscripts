// ==UserScript==
// @name         WebMCP for Power.fi
// @namespace    https://github.com/Jaakkonen/webmcp-userscripts
// @version      0.1.0
// @description  Read-only WebMCP tools for Power.fi: find stores, search products and Outlet items, and inspect product or outlet details.
// @license      MIT
// @match        https://www.power.fi/*
// @updateURL    https://raw.githubusercontent.com/Jaakkonen/webmcp-userscripts/main/scripts/power.user.js
// @downloadURL  https://raw.githubusercontent.com/Jaakkonen/webmcp-userscripts/main/scripts/power.user.js
// @grant        none
// @noframes
// ==/UserScript==

(() => {
  "use strict";
  const context = document.modelContext;
  if (!context?.registerTool) {
    console.warn("[WebMCP for Power.fi] this browser has no document.modelContext");
    return;
  }

  const SORT_IDS = { price_asc: 1, price_desc: 2, relevance: 5 };

  async function getJson(path) {
    const response = await fetch(path, { headers: { Accept: "application/json" } });
    if (response.status === 404) throw new Error("Not found on Power.fi.");
    if (response.status === 403 || response.status === 429) {
      throw new Error("Power.fi refused the request. Open its browser tab and complete any check shown there.");
    }
    if (!response.ok) throw new Error(`Power.fi answered HTTP ${response.status}`);
    return response.json();
  }

  const absUrl = (path) => (path ? `https://www.power.fi${path}` : null);

  const formatProduct = (p) => ({
    productId: p.productId,
    title: p.title ?? null,
    brand: p.manufacturerName ?? null,
    category: p.categoryName ?? null,
    price: p.price ?? null,
    webStockStatus: p.webStockStatus ?? null,
    stockCount: p.stockCount ?? null,
    clickAndCollectStoreCount: p.clickNCollectStoreCount ?? null,
    storeAvailabilityCount: p.storeAvailabilityCount ?? null,
    url: absUrl(p.url),
    ...(p.outletId && {
      outlet: {
        outletId: p.outletId,
        normalPrice: p.outletProductNormalPrice ?? null,
        reason: p.outletReason ?? null,
        storeId: p.outletStoreId ?? null,
        store: p.outletStoreShort ?? null,
        url: absUrl(p.outletUrl),
      },
    }),
  });

  const tools = [
    {
      name: "power_search_stores",
      description:
        "Find Power.fi stores by name, city or region. Returns storeId values for filtering outlet or store-stock searches.",
      properties: {
        query: { type: "string", minLength: 1, description: "Store name, city or region, e.g. espoo, tammisto, vantaa." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Most stores to return. Default 10." },
      },
      required: ["query"],
      async execute({ query, limit = 10 }) {
        const stores = await getJson("/api/v2/stores");
        const needle = query.trim().toLowerCase();
        const matches = stores
          .filter((s) =>
            [s.name, s.city, s.regionName, s.address]
              .filter(Boolean)
              .some((field) => field.toLowerCase().includes(needle)),
          )
          .slice(0, limit)
          .map((s) => ({
            storeId: s.storeId,
            name: s.name,
            city: s.city,
            region: s.regionName,
            address: s.address,
            zipCode: s.zipCode,
            openingHours: (s.workingSchedule ?? []).slice(0, 7).map((d) => ({
              date: d.date?.slice(0, 10) ?? null,
              hours: d.hours || "closed",
              ...(d.specialOpenTimeName && { note: d.specialOpenTimeName }),
            })),
          }));
        return { stores: matches };
      },
    },
    {
      name: "power_search_products",
      description:
        "Search Power.fi products or Outlet items. Prices are in euros. Set outlet=true for Outlet returns (optionally filtered to one store with outletStoreId).",
      properties: {
        query: { type: "string", minLength: 1, description: "Search words, e.g. iphone, macbook air, kahvikone." },
        outlet: { type: "boolean", description: "Only search Outlet items. Default false." },
        outletStoreId: { type: "integer", minimum: 1, description: "Filter Outlet items to one storeId from power_search_stores." },
        stockStoreId: { type: "integer", minimum: 1, description: "Filter normal search by store stock using storeId." },
        sort: {
          type: "string",
          enum: ["relevance", "price_asc", "price_desc"],
          description: "Sort order. Default relevance.",
        },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Most results to return. Default 10." },
        offset: { type: "integer", minimum: 0, description: "Results to skip. Default 0." },
      },
      required: ["query"],
      async execute({ query, outlet = false, outletStoreId, stockStoreId, sort = "relevance", limit = 10, offset = 0 }) {
        const params = new URLSearchParams({
          q: query,
          size: String(limit),
          from: String(offset),
          s: String(SORT_IDS[sort]),
        });
        if (outlet || outletStoreId) params.set("o", "true");
        if (outletStoreId) params.set("os", String(outletStoreId));
        if (stockStoreId) params.set("ss", String(stockStoreId));
        const data = await getJson(`/api/v2/productlists?${params.toString()}`);
        return {
          totalProductCount: data.totalProductCount ?? 0,
          isLastPage: Boolean(data.isLastPage),
          products: (data.products ?? []).map(formatProduct),
        };
      },
    },
    {
      name: "power_get_product",
      description: "Get full details for a Power.fi product by productId.",
      properties: {
        productId: { type: "integer", minimum: 1, description: "Product ID from power_search_products." },
      },
      required: ["productId"],
      async execute({ productId }) {
        const items = await getJson(`/api/v2/products?ids=${productId}`);
        const p = Array.isArray(items) ? items[0] : null;
        if (!p) throw new Error(`Product ${productId} not found.`);
        return {
          ...formatProduct(p),
          shortDescription: p.shortDescription ?? null,
          salesArguments: p.salesArguments ?? null,
          warrantyMonths: p.warranty ?? null,
        };
      },
    },
    {
      name: "power_get_outlet_item",
      description: "Get full details for a Power.fi Outlet item by outletId.",
      properties: {
        outletId: { type: "integer", minimum: 1, description: "Outlet ID from power_search_products (outlet.outletId)." },
      },
      required: ["outletId"],
      async execute({ outletId }) {
        const items = await getJson(`/api/v2/products/outlet?outletIds=${outletId}`);
        const p = Array.isArray(items) ? items[0] : null;
        if (!p) throw new Error(`Outlet item ${outletId} not found.`);
        return {
          ...formatProduct(p),
          shortDescription: p.shortDescription ?? null,
          salesArguments: p.salesArguments ?? null,
          warrantyMonths: p.warranty ?? null,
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
