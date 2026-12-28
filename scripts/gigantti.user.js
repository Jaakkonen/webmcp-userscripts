// ==UserScript==
// @name         WebMCP for Gigantti.fi
// @namespace    https://github.com/Jaakkonen/webmcp-userscripts
// @version      0.2.0
// @description  Read-only WebMCP tools for Gigantti.fi via its Algolia and tRPC APIs: search stores, products and Outlet items with stock, price and condition filters, and inspect product details.
// @license      MIT
// @match        https://www.gigantti.fi/*
// @updateURL    https://raw.githubusercontent.com/Jaakkonen/webmcp-userscripts/main/scripts/gigantti.user.js
// @downloadURL  https://raw.githubusercontent.com/Jaakkonen/webmcp-userscripts/main/scripts/gigantti.user.js
// @grant        none
// @noframes
// ==/UserScript==

(() => {
  "use strict";
  const context = document.modelContext;
  if (!context?.registerTool) {
    console.warn("[WebMCP for Gigantti.fi] this browser has no document.modelContext");
    return;
  }

  const ALGOLIA_APP_ID = "Z0FL7R8UBH";
  const ALGOLIA_BASE = `https://${ALGOLIA_APP_ID}-dsn.algolia.net/1/indexes`;
  const SORT_INDICES = {
    popularity: "commerce_b2c_OCFIGIG",
    "price-asc": "commerce_b2c_OCFIGIG_price-asc",
    "price-desc": "commerce_b2c_OCFIGIG_price-desc",
    wholesalestock_desc: "commerce_b2c_OCFIGIG_wholesalestock_desc",
    rating_desc: "commerce_b2c_OCFIGIG_rating_desc",
  };

  let cachedApiKey;
  let cachedStores;

  async function fetchApiKey() {
    const response = await fetch("/api/algolia/signed-api-key", {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
    });
    if (response.status === 403 || response.status === 429) {
      throw new Error("Gigantti.fi refused the request. Open its browser tab and complete any check shown there.");
    }
    if (!response.ok) throw new Error(`Gigantti.fi signed-api-key answered HTTP ${response.status}`);
    const data = await response.json();
    if (!data?.apiKey) throw new Error("Gigantti.fi did not return an Algolia API key.");
    cachedApiKey = data.apiKey;
    return cachedApiKey;
  }

  async function algoliaRequest(path, init = {}, retried = false) {
    const apiKey = cachedApiKey ?? (await fetchApiKey());
    const response = await fetch(`${ALGOLIA_BASE}${path}`, {
      ...init,
      headers: {
        Accept: "application/json",
        ...(init.body && { "Content-Type": "application/json" }),
        "x-algolia-application-id": ALGOLIA_APP_ID,
        "x-algolia-api-key": apiKey,
        ...(init.headers ?? {}),
      },
    });
    // The signed Algolia key expires; refresh once and retry on 403.
    if (response.status === 403 && !retried) {
      cachedApiKey = undefined;
      return algoliaRequest(path, init, true);
    }
    if (response.status === 404) throw new Error("Not found on Gigantti.fi.");
    if (!response.ok) throw new Error(`Gigantti.fi search answered HTTP ${response.status}`);
    return response.json();
  }

  async function getStores() {
    if (cachedStores) return cachedStores;
    const input = encodeURIComponent(JSON.stringify({ "0": { articles: [] } }));
    const response = await fetch(`/api/trpc/location.getStoreFinderStores?batch=1&input=${input}`, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`Gigantti.fi stores answered HTTP ${response.status}`);
    const data = await response.json();
    const stores = data?.[0]?.result?.data?.stores;
    if (!Array.isArray(stores)) throw new Error("Unexpected Gigantti.fi stores response.");
    cachedStores = stores;
    return stores;
  }

  async function getStoreNameMap() {
    try {
      const stores = await getStores();
      return new Map(stores.map((s) => [String(s.id), s.displayName]));
    } catch {
      return new Map();
    }
  }

  const quoteFilterValue = (value) => `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

  function skuFromInput(value) {
    const raw = String(value ?? "").trim();
    if (/^\d+$/.test(raw)) return raw;
    const match = raw.match(/\/(\d+)(?:[/?#]|$)/);
    return match ? match[1] : null;
  }

  function formatHit(hit, storeNames, includeDetails = false) {
    const storeIds = Array.isArray(hit.storesWithStock) ? hit.storesWithStock.map(String) : [];
    const stores = storeIds.map((id) => ({
      storeId: id,
      name: storeNames.get(id) ?? null,
    }));
    const item = {
      sku: hit.articleNumber ?? hit.objectID ?? null,
      name: hit.title || hit.name || null,
      brand: hit.brand ?? null,
      gtin: hit.GTIN ?? null,
      price: hit.price?.amount ?? null,
      currency: hit.price?.currency ?? "EUR",
      beforePrice: hit.beforePrice?.amount ?? hit.beforePrice ?? null,
      customerClubPrice: hit.customerClubPrice?.amount ?? hit.customerClubPrice ?? null,
      seller: hit.sellerName ?? null,
      onlineInStock: hit.wholeSaleStock?.inStock ?? null,
      onlineStock: hit.wholeSaleStock?.display ?? null,
      storeStockCount: storeIds.length,
      ...(includeDetails ? { stores } : { storeIds }),
      rating: hit.rating
        ? { average: hit.rating.averageRating ?? null, reviews: hit.rating.totalReviewCount ?? null }
        : null,
      isOutlet: hit.articleType === "ZHAB" || Boolean(hit.bItem),
      ...(hit.bItem && {
        outlet: {
          grade: hit.bItem.bGrade ?? null,
          condition: hit.bItem.bGradeTitle ?? null,
          description: hit.bItem.bGradeDescription ?? null,
          normalPrice: hit.bItem.aItemPrice ?? null,
        },
      }),
      ...(hit.cheapestBItem && { cheapestOutletPrice: hit.cheapestBItem.price?.amount ?? hit.cheapestBItem.price ?? null }),
      url: hit.productUrl ?? hit.urlB2C ?? null,
    };
    if (includeDetails) {
      item.shortDescription = hit.shortDescription ?? null;
      item.bulletPoints = Array.isArray(hit.bulletPoints) ? hit.bulletPoints : [];
      item.earliestIncoming = hit.wholeSaleStock?.earliestIncoming ?? null;
      item.buyableOnline = hit.isBuyableOnline ?? null;
      item.collectAtStore = hit.collectAtStore ?? null;
    }
    return item;
  }

  const tools = [
    {
      name: "gigantti_search_stores",
      description:
        "Find Gigantti.fi stores by name, city or street address. Returns storeId values for filtering product or Outlet searches by store stock.",
      properties: {
        query: { type: "string", minLength: 1, description: "Store name, city or address, e.g. espoo, kaleva, vantaa." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Most stores to return. Default 10." },
      },
      required: ["query"],
      async execute({ query, limit = 10 }) {
        const stores = await getStores();
        const needle = query.trim().toLowerCase();
        const matches = stores
          .filter((s) =>
            [s.displayName, s.address?.city, s.address?.street, s.address?.zip]
              .filter(Boolean)
              .some((field) => String(field).toLowerCase().includes(needle)),
          )
          .slice(0, limit)
          .map((s) => ({
            storeId: String(s.id),
            name: s.displayName,
            address: [s.address?.street, s.address?.nr].filter(Boolean).join(" ") || null,
            zipCode: s.address?.zip ?? null,
            city: s.address?.city ?? null,
            collectAtStore: s.collectAtStore ?? null,
            shipFromStore: s.shipFromStore ?? null,
            url: s.url ? `https://www.gigantti.fi${s.url}` : null,
          }));
        return { stores: matches };
      },
    },
    {
      name: "gigantti_search_products",
      description:
        "Search Gigantti.fi products or Outlet (returned / B-grade) items directly via Gigantti's Algolia search index. Prices are public (inc. VAT) in euros.",
      properties: {
        query: { type: "string", description: "Search words, e.g. iphone, rtx 5080. May be empty when browsing Outlet." },
        outlet: { type: "boolean", description: "Only return Outlet (articleType:ZHAB) items. Default false." },
        storeId: { type: "string", pattern: "^[0-9]+$", description: "Filter to items in stock at this storeId from gigantti_search_stores." },
        condition: { type: "string", minLength: 1, description: "Exact Outlet condition grade from gigantti_list_outlet_conditions." },
        seller: { type: "string", minLength: 1, description: "Filter by sellerName, e.g. Gigantti." },
        minPrice: { type: "number", minimum: 0, description: "Minimum public price in euros." },
        maxPrice: { type: "number", minimum: 0, description: "Maximum public price in euros." },
        inStockOnline: { type: "boolean", description: "Only return items available in online stock." },
        sort: {
          type: "string",
          enum: Object.keys(SORT_INDICES),
          description: "Sort order. Default popularity.",
        },
        page: { type: "integer", minimum: 1, description: "Page number (1-indexed). Default 1." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Results per page. Default 10." },
      },
      async execute({
        query = "",
        outlet = false,
        storeId,
        condition,
        seller,
        minPrice,
        maxPrice,
        inStockOnline = false,
        sort = "popularity",
        page = 1,
        limit = 10,
      }) {
        const filters = [];
        if (outlet || condition) filters.push("articleType:ZHAB");
        if (storeId) filters.push(`storesWithStock:${storeId}`);
        if (condition) filters.push(`bItem.bGradeTitle:${quoteFilterValue(condition)}`);
        if (seller) filters.push(`sellerName:${quoteFilterValue(seller)}`);
        if (minPrice !== undefined) filters.push(`price.amount >= ${minPrice}`);
        if (maxPrice !== undefined) filters.push(`price.amount <= ${maxPrice}`);
        if (inStockOnline) filters.push("wholeSaleStock.inStock:true");

        const index = SORT_INDICES[sort] ?? SORT_INDICES.popularity;
        const body = {
          query,
          page: page - 1,
          hitsPerPage: limit,
          ...(filters.length > 0 && { filters: filters.join(" AND ") }),
        };
        const [data, storeNames] = await Promise.all([
          algoliaRequest(`/${index}/query`, { method: "POST", body: JSON.stringify(body) }),
          getStoreNameMap(),
        ]);
        return {
          totalHits: data.nbHits ?? 0,
          page: (data.page ?? 0) + 1,
          numPages: data.nbPages ?? 0,
          products: (data.hits ?? []).map((hit) => formatHit(hit, storeNames, false)),
        };
      },
    },
    {
      name: "gigantti_list_outlet_conditions",
      description: "List current Gigantti.fi Outlet condition grade labels and item counts.",
      properties: {},
      async execute() {
        const data = await algoliaRequest(`/${SORT_INDICES.popularity}/query`, {
          method: "POST",
          body: JSON.stringify({
            query: "",
            hitsPerPage: 0,
            filters: "articleType:ZHAB",
            facets: ["bItem.bGradeTitle"],
            maxValuesPerFacet: 50,
          }),
        });
        const counts = data.facets?.["bItem.bGradeTitle"] ?? {};
        return {
          totalOutletItems: data.nbHits ?? 0,
          conditions: Object.entries(counts)
            .sort(([, a], [, b]) => b - a)
            .map(([label, count]) => ({ label, count })),
        };
      },
    },
    {
      name: "gigantti_get_product",
      description:
        "Get full details and resolved per-store stock for a Gigantti.fi product or Outlet item by SKU or /product/... URL.",
      properties: {
        skuOrUrl: {
          type: "string",
          minLength: 1,
          description: "Product SKU (e.g. 994579) or Gigantti.fi /product/... URL.",
        },
      },
      required: ["skuOrUrl"],
      async execute({ skuOrUrl }) {
        const sku = skuFromInput(skuOrUrl);
        if (!sku) return { error: "Provide a numeric SKU or a Gigantti.fi /product/.../<sku> URL." };
        const [hit, storeNames] = await Promise.all([
          algoliaRequest(`/${SORT_INDICES.popularity}/${encodeURIComponent(sku)}`),
          getStoreNameMap(),
        ]);
        return formatHit(hit, storeNames, true);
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
