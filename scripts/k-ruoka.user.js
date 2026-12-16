// ==UserScript==
// @name         WebMCP for K-Ruoka
// @namespace    https://github.com/Jaakkonen/webmcp-userscripts
// @version      0.1.0
// @description  Read-only WebMCP tools for K-Ruoka: find stores, and search a store's products with prices and availability.
// @license      MIT
// @match        https://www.k-ruoka.fi/*
// @updateURL    https://raw.githubusercontent.com/Jaakkonen/webmcp-userscripts/main/scripts/k-ruoka.user.js
// @downloadURL  https://raw.githubusercontent.com/Jaakkonen/webmcp-userscripts/main/scripts/k-ruoka.user.js
// @grant        none
// @noframes
// ==/UserScript==

(() => {
  "use strict";
  const context = document.modelContext;
  if (!context?.registerTool) {
    console.warn("[WebMCP for K-Ruoka] this browser has no document.modelContext");
    return;
  }

  // The API refuses requests from outdated pages by the site's build number,
  // which the page's own script URLs carry (/assets/b-<number>/).
  const build = () =>
    [...document.scripts].map((s) => s.src.match(/\/assets\/b-(\d+)\//)?.[1]).find(Boolean);

  async function post(path, body) {
    const headers = { Accept: "application/json" };
    if (build()) headers["X-K-Build-Number"] = build();
    if (body) headers["Content-Type"] = "application/json";
    const response = await fetch(`/kr-api/${path}`, {
      method: "POST",
      headers,
      body: body && JSON.stringify(body),
    });
    if (response.status === 409) throw new Error("K-Ruoka was updated. Reload its browser tab, then try again.");
    if (response.status === 403) throw new Error("K-Ruoka refused the request. Open its browser tab and complete any check shown there.");
    if (!response.ok) throw new Error(`K-Ruoka answered HTTP ${response.status}`);
    return response.json();
  }

  const name = (value) => value?.finnish ?? value?.english ?? value?.swedish ?? null;
  const price = (p) =>
    p && {
      price: p.price,
      unit: p.unit,
      unitPrice: p.unitPrice && { value: p.unitPrice.value, unit: p.unitPrice.unit },
      ...(p.isApproximate && { approximate: true }),
      ...(p.amount && { amount: p.amount }),
      ...(p.endDate && { validFrom: p.startDate, validUntil: p.endDate }),
    };

  const limit = { type: "integer", minimum: 1, maximum: 50, description: "Most results to return. Default 10." };
  const tools = [
    {
      name: "kruoka_search_stores",
      description: "Find K-Citymarket, K-Supermarket and K-Market stores by name or place. Gives the storeId that product search needs.",
      properties: {
        query: { type: "string", minLength: 1, description: "Store name, district or city, e.g. otaniemi." },
        limit,
      },
      required: ["query"],
      async execute({ query, limit = 10 }) {
        const { results, totalHits } = await post("stores/search", { query, offset: 0, limit });
        return {
          totalHits,
          stores: results.map((s) => ({
            storeId: s.id,
            name: s.name,
            location: s.location,
            openingHours: (s.openNextTwoDays ?? []).map((d) => ({
              date: d.date.slice(0, 10),
              hours: d.notAvailable ? null : d.closedAllDay ? "closed" : `${d.opens}-${d.closes}`,
            })),
          })),
        };
      },
    },
    {
      name: "kruoka_search_products",
      description: "Search one K-store's products. Prices are in euros and, like availability, specific to that store. An offer price may need several items (amount).",
      properties: {
        query: { type: "string", minLength: 1, description: "Search words, best in Finnish, e.g. kaurajuoma." },
        storeId: { type: "string", pattern: "^[A-Za-z0-9]+$", description: "From kruoka_search_stores, e.g. N137." },
        limit,
        offset: { type: "integer", minimum: 0, description: "Results to skip, for the next page. Default 0." },
      },
      required: ["query", "storeId"],
      async execute({ query, storeId, limit = 10, offset = 0 }) {
        const { result, totalHits } = await post(
          `v2/product-search/${encodeURIComponent(query)}?storeId=${encodeURIComponent(storeId)}&offset=${offset}&limit=${limit}`,
        );
        return {
          totalHits,
          products: result
            .filter((r) => r.type === "product")
            .map(({ product }) => {
              const { normal, ...offers } = product.mobilescan?.pricing ?? {};
              return {
                ean: product.ean,
                name: name(product.localizedName),
                brand: product.brand?.name ?? null,
                inStore: product.availability?.store ?? null,
                online: product.availability?.web ?? null,
                price: price(normal) ?? null,
                offers: Object.entries(offers)
                  .filter(([, offer]) => typeof offer?.price === "number")
                  .map(([kind, offer]) => ({ kind, ...price(offer) })),
              };
            }),
        };
      },
    },
  ];

  for (const { properties, required = [], execute, ...tool } of tools) {
    context.registerTool({
      ...tool,
      // Browsers replace a thrown error with "Tool execution failed", which
      // would hide what to do about it from the agent.
      execute: (input) => execute(input ?? {}).catch((error) => ({ error: error.message })),
      inputSchema: { type: "object", properties, required, additionalProperties: false },
      annotations: { readOnlyHint: true },
    });
  }
})();
