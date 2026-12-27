// ==UserScript==
// @name         WebMCP for Tori.fi
// @namespace    https://github.com/Jaakkonen/webmcp-userscripts
// @version      0.1.0
// @description  Read-only WebMCP tools for Tori.fi: search listings with filters and inspect individual listings.
// @license      MIT
// @match        https://www.tori.fi/*
// @updateURL    https://raw.githubusercontent.com/Jaakkonen/webmcp-userscripts/main/scripts/tori.user.js
// @downloadURL  https://raw.githubusercontent.com/Jaakkonen/webmcp-userscripts/main/scripts/tori.user.js
// @grant        none
// @noframes
// ==/UserScript==

(() => {
  "use strict";
  const context = document.modelContext;
  if (!context?.registerTool) {
    console.warn("[WebMCP for Tori.fi] this browser has no document.modelContext");
    return;
  }

  const REGIONS = {
    ahvenanmaa: "0.100015",
    "etelä-karjala": "0.100014",
    "etelä-pohjanmaa": "0.100006",
    "etelä-savo": "0.100013",
    kainuu: "0.100003",
    "kanta-häme": "0.100017",
    "keski-pohjanmaa": "0.100004",
    "keski-suomi": "0.100007",
    kymenlaakso: "0.100020",
    lappi: "0.100001",
    pirkanmaa: "0.100011",
    pohjanmaa: "0.100005",
    "pohjois-karjala": "0.100009",
    "pohjois-pohjanmaa": "0.100002",
    "pohjois-savo": "0.100008",
    "päijät-häme": "0.100012",
    satakunta: "0.100010",
    uusimaa: "0.100018",
    "varsinais-suomi": "0.100016",
  };

  const CONDITIONS = { new: "1", like_new: "2", good: "3", fair: "4", needs_repair: "5" };
  const SELLERS = { private: "1", business: "3" };
  const TRADE_TYPES = { for_sale: "1", giveaway: "2", wanted: "3" };
  const SHIPPING = { toridiili: "0", free: "1" };

  async function getHtml(path) {
    const response = await fetch(path, { headers: { Accept: "text/html" } });
    if (response.status === 404) throw new Error("Listing not found on Tori.fi.");
    if (response.status === 403 || response.status === 429) {
      throw new Error("Tori.fi refused the request. Open its browser tab and complete any check shown there.");
    }
    if (!response.ok) throw new Error(`Tori.fi answered HTTP ${response.status}`);
    return response.text();
  }

  function decodeBase64Json(raw) {
    const bytes = Uint8Array.from(atob(raw.trim()), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  function parseSearchPayload(html) {
    const scripts = html.matchAll(/<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/g);
    for (const [, content] of scripts) {
      const trimmed = content.trim();
      if (!trimmed || trimmed.startsWith("{") || trimmed.startsWith("[")) continue;
      let parsed;
      try {
        parsed = decodeBase64Json(trimmed);
      } catch {
        continue;
      }
      if (!Array.isArray(parsed?.queries)) continue;
      const entry = parsed.queries.find(
        (q) => Array.isArray(q?.queryKey) && q.queryKey[0]?.scope === "search",
      );
      if (entry?.state?.data?.docs) return entry.state.data;
    }
    throw new Error("Could not find search results in Tori.fi page data.");
  }

  // Item pages embed React Router hydration data with the full listing record.
  function parseListingHydration(html) {
    const match = html.match(/window\.__staticRouterHydrationData = JSON\.parse\("((?:\\.|[^"\\])*)"\);/);
    if (!match) return null;
    try {
      const data = JSON.parse(JSON.parse(`"${match[1]}"`));
      const loader = data?.loaderData?.["item-recommerce"];
      return loader?.itemData ?? (loader?.description !== undefined ? loader : null);
    } catch {
      return null;
    }
  }

  function categoryPath(cat) {
    const parts = [];
    for (let node = cat; node; node = node.parent) {
      if (node.value) parts.unshift(node.value);
    }
    return parts.length ? parts.join(" > ") : null;
  }

  function resolveLocation(value) {
    if (!value) return undefined;
    if (/^\d+\.\d+(?:\.\d+)*$/.test(value)) return value;
    return REGIONS[value.trim().toLowerCase()] ?? undefined;
  }

  const tools = [
    {
      name: "tori_search_listings",
      description:
        "Search Tori.fi for-sale listings. Prices are in euros. Supports sorting, price bounds, Finnish region names (or raw Tori location codes), condition, seller type, trade type and ToriDiili shipping.",
      properties: {
        query: { type: "string", minLength: 1, description: "Search words, e.g. iphone 15 pro or thinkpad." },
        sort: {
          type: "string",
          enum: ["RELEVANCE", "PRICE_ASC", "PRICE_DESC", "PUBLISHED_DESC", "PUBLISHED_ASC", "CLOSEST"],
          description: "Sort order. Default RELEVANCE.",
        },
        priceFrom: { type: "integer", minimum: 0, description: "Minimum price in euros." },
        priceTo: { type: "integer", minimum: 0, description: "Maximum price in euros." },
        location: {
          type: "string",
          description: "Finnish region name (e.g. Uusimaa, Pirkanmaa, Varsinais-Suomi) or Tori location code (e.g. 0.100018).",
        },
        condition: {
          type: "string",
          enum: ["new", "like_new", "good", "fair", "needs_repair"],
          description: "Filter by item condition.",
        },
        seller: {
          type: "string",
          enum: ["private", "business"],
          description: "Filter by private or business seller.",
        },
        tradeType: {
          type: "string",
          enum: ["for_sale", "giveaway", "wanted"],
          description: "Listing type. Default includes all unless set.",
        },
        shipping: {
          type: "string",
          enum: ["toridiili", "free"],
          description: "Filter by ToriDiili or free shipping.",
        },
        page: { type: "integer", minimum: 1, maximum: 50, description: "Page number (1-indexed). Default 1." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Most listings to return from the page. Default 15." },
      },
      required: ["query"],
      async execute({ query, sort = "RELEVANCE", priceFrom, priceTo, location, condition, seller, tradeType, shipping, page = 1, limit = 15 }) {
        const params = new URLSearchParams({ q: query, sort });
        if (priceFrom !== undefined) params.set("price_from", String(priceFrom));
        if (priceTo !== undefined) params.set("price_to", String(priceTo));
        if (location !== undefined) {
          const code = resolveLocation(location);
          if (!code) {
            return {
              error: `Unknown location "${location}". Use a Finnish region name (e.g. Uusimaa, Pirkanmaa) or a Tori location code like 0.100018.`,
            };
          }
          params.set("location", code);
        }
        if (condition) params.set("condition", CONDITIONS[condition]);
        if (seller) params.set("dealer_segment", SELLERS[seller]);
        if (tradeType) params.set("trade_type", TRADE_TYPES[tradeType]);
        if (shipping) params.set("shipping_types", SHIPPING[shipping]);
        if (page > 1) params.set("page", String(page));

        const data = parseSearchPayload(await getHtml(`/recommerce/forsale/search?${params.toString()}`));
        const listings = (data.docs ?? []).slice(0, limit).map((d) => ({
          adId: String(d.ad_id ?? d.id),
          title: d.heading ?? null,
          price: d.price?.amount ?? null,
          currency: d.price?.currency_code ?? "EUR",
          location: d.location ?? null,
          brand: d.brand ?? null,
          tradeType: d.trade_type ?? null,
          sellerType: d.flags?.includes("private") ? "private" : d.flags?.includes("business") ? "business" : null,
          shipping: d.labels?.map((l) => l.text).filter(Boolean) ?? [],
          publishedAt: typeof d.timestamp === "number" ? new Date(d.timestamp).toISOString() : null,
          url: d.canonical_url ?? `https://www.tori.fi/recommerce/forsale/item/${d.ad_id ?? d.id}`,
        }));
        return {
          totalMatches: data.metadata?.result_size?.match_count ?? listings.length,
          page: data.metadata?.paging?.current ?? page,
          lastPage: data.metadata?.paging?.last ?? 1,
          listings,
        };
      },
    },
    {
      name: "tori_get_listing",
      description: "Get full details for one Tori.fi listing by adId (full description, price, condition, attributes, category and sold status).",
      properties: {
        adId: { type: "string", pattern: "^[0-9]+$", description: "Listing ID from tori_search_listings, e.g. 51630470." },
      },
      required: ["adId"],
      async execute({ adId }) {
        const html = await getHtml(`/recommerce/forsale/item/${encodeURIComponent(adId)}`);
        const item = parseListingHydration(html);
        if (!item) {
          throw new Error("Could not parse Tori.fi listing details.");
        }
        const attributes = Array.isArray(item.extras)
          ? Object.fromEntries(item.extras.filter((e) => e?.label && e?.value).map((e) => [e.label, e.value]))
          : {};
        return {
          adId,
          title: item.title ?? null,
          price: typeof item.price === "number" ? item.price : item.price === undefined ? 0 : null,
          currency: "EUR",
          tradeType: item.adViewTypeLabel ?? null,
          category: categoryPath(item.category),
          available: typeof item.disposed === "boolean" ? !item.disposed : null,
          description: item.description ?? null,
          attributes,
          location: item.location?.postalName ?? null,
          postalCode: item.location?.postalCode ?? null,
          url: `https://www.tori.fi/recommerce/forsale/item/${adId}`,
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
