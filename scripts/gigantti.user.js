// ==UserScript==
// @name         WebMCP for Gigantti.fi
// @namespace    https://github.com/Jaakkonen/webmcp-userscripts
// @version      0.1.0
// @description  Read-only WebMCP tools for Gigantti.fi: search products, browse Outlet listings with condition/seller/sort filters, and inspect product details.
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

  const SORT_VALUES = ["popularity", "price-asc", "price-desc", "wholesalestock_desc", "rating_desc"];
  const OUTLET_CONDITIONS = [
    "Uudenveroinen - alkuperäisessä pakkauksessa",
    "Uudenveroinen - pakkauksessa",
    "Uudenveroinen - ei alkuperäistä pakkausta",
    "Käytetty - vähäisiä käytön jälkiä",
    "Käytetty - käytön jälkiä",
    "Käytetty - selkeitä käytön jälkiä",
  ];

  const normalizeSpace = (text) =>
    String(text ?? "").replace(/[\u00a0\u202f\s]+/g, " ").trim();

  function parseEuro(text) {
    if (text === undefined || text === null) return null;
    const cleaned = normalizeSpace(text).replace(/[^\d,.-]/g, "");
    if (!cleaned) return null;
    const num = Number(cleaned.replace(",", "."));
    return Number.isFinite(num) ? num : null;
  }

  function skuFromUrl(url) {
    const match = String(url ?? "").match(/\/(\d+)(?:[/?#]|$)/);
    return match ? match[1] : null;
  }

  function absGiganttiUrl(href) {
    if (!href) return null;
    if (href.startsWith("/")) return `https://www.gigantti.fi${href}`;
    try {
      const parsed = new URL(href);
      if (parsed.origin === "https://www.gigantti.fi") return parsed.toString();
      return null;
    } catch {
      return null;
    }
  }

  async function getHtml(path) {
    const response = await fetch(path, { headers: { Accept: "text/html" } });
    if (response.status === 404) throw new Error("Not found on Gigantti.fi.");
    if (response.status === 403 || response.status === 429) {
      throw new Error("Gigantti.fi refused the request. Open its browser tab and complete any check shown there.");
    }
    if (!response.ok) throw new Error(`Gigantti.fi answered HTTP ${response.status}`);
    return response.text();
  }

  function parseHtml(html) {
    return new DOMParser().parseFromString(html, "text/html");
  }

  function parseProductCards(doc, limit) {
    const cards = [...doc.querySelectorAll('[data-testid="product-card"]')];
    return cards.slice(0, limit).map((card) => {
      const link =
        card.querySelector('h2 a[href^="/product/"]') ??
        card.querySelector('a[href^="/product/"]');
      const href = link?.getAttribute("href") ?? null;
      const url = absGiganttiUrl(href);
      const text = normalizeSpace(card.textContent);
      const outletPriceMatch = text.match(/Outlet-hinta\s*([\d\s,.]+)\s*€/i);
      const normalPriceMatch = text.match(/Hinta uutena\s*([\d\s,.]+)\s*€/i);
      const incVat = [...card.querySelectorAll("span.inc-vat")]
        .map((el) => normalizeSpace(el.textContent))
        .find((t) => !/Hinta uutena/i.test(t) && /€/.test(t));
      const price = outletPriceMatch
        ? parseEuro(outletPriceMatch[1])
        : parseEuro(incVat);
      const normalPrice = normalPriceMatch ? parseEuro(normalPriceMatch[1]) : null;
      const condition = OUTLET_CONDITIONS.find((label) => text.includes(label)) ?? null;
      return {
        sku: skuFromUrl(href),
        name: normalizeSpace(link?.textContent) || null,
        price,
        ...(normalPrice !== null && { normalPrice }),
        currency: "EUR",
        isOutlet: Boolean(href?.startsWith("/product/outlet/")),
        ...(condition && { condition }),
        url,
      };
    });
  }

  function parseTotalCount(doc) {
    const bodyText = normalizeSpace(doc.body?.textContent ?? "");
    const match = bodyText.match(/(\d[\d\s]*)\s+tuotetta/i);
    if (!match) return null;
    const count = Number(normalizeSpace(match[1]).replace(/\s/g, ""));
    return Number.isFinite(count) ? count : null;
  }

  function parseProductJsonLd(doc) {
    for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const parsed = JSON.parse(script.textContent);
        const items = Array.isArray(parsed) ? parsed : [parsed];
        const product = items.find((item) => item?.["@type"] === "Product");
        if (product) return product;
      } catch {
        continue;
      }
    }
    return null;
  }

  const tools = [
    {
      name: "gigantti_search_products",
      description:
        "Search Gigantti.fi products. Prices are public (inc. VAT) in euros. Supports sorting and pagination (48 items per page).",
      properties: {
        query: { type: "string", minLength: 1, description: "Search words, e.g. iphone, rtx 5080, espresso." },
        sort: {
          type: "string",
          enum: SORT_VALUES,
          description: "Sort order. Default popularity.",
        },
        page: { type: "integer", minimum: 1, description: "Page number (1-indexed, 48 products/page). Default 1." },
        limit: { type: "integer", minimum: 1, maximum: 48, description: "Most results to return from the page. Default 10." },
      },
      required: ["query"],
      async execute({ query, sort = "popularity", page = 1, limit = 10 }) {
        const params = new URLSearchParams({ q: query });
        if (sort !== "popularity") params.set("sortby", sort);
        const basePath = page > 1 ? `/search/page-${page}` : "/search";
        const doc = parseHtml(await getHtml(`${basePath}?${params.toString()}`));
        const products = parseProductCards(doc, limit);
        return {
          page,
          totalEstimate: parseTotalCount(doc),
          products,
        };
      },
    },
    {
      name: "gigantti_search_outlet",
      description:
        "Browse Gigantti.fi Outlet (returned / B-grade) listings with prices, normal prices, and condition grades. Supports filtering by condition and seller, sorting, and pagination (48 items/page).",
      properties: {
        condition: {
          type: "string",
          enum: OUTLET_CONDITIONS,
          description: "Exact Finnish Outlet condition grade label.",
        },
        seller: { type: "string", minLength: 1, description: "Optional seller name filter (1|sellerName[])." },
        sort: {
          type: "string",
          enum: SORT_VALUES,
          description: "Sort order. Default popularity.",
        },
        page: { type: "integer", minimum: 1, description: "Page number (1-indexed, 48 products/page). Default 1." },
        limit: { type: "integer", minimum: 1, maximum: 48, description: "Most results to return from the page. Default 10." },
      },
      async execute({ condition, seller, sort = "popularity", page = 1, limit = 10 }) {
        const params = new URLSearchParams();
        if (sort !== "popularity") params.set("sortby", sort);
        if (condition) params.set("1|bItem.bGradeTitle[]", condition);
        if (seller) params.set("1|sellerName[]", seller);
        const basePath = page > 1 ? `/outlet/page-${page}` : "/outlet";
        const query = params.toString();
        const doc = parseHtml(await getHtml(query ? `${basePath}?${query}` : basePath));
        const products = parseProductCards(doc, limit);
        return {
          page,
          totalEstimate: parseTotalCount(doc),
          products,
        };
      },
    },
    {
      name: "gigantti_get_product",
      description:
        "Get details for one Gigantti.fi product or Outlet item by its /product/... path or https://www.gigantti.fi/product/... URL. Returns public (inc. VAT) price, normal price for Outlet items, condition, description, availability, pickup summary, and specs.",
      properties: {
        url: {
          type: "string",
          minLength: 1,
          description: "Product URL or relative path from gigantti_search_products / gigantti_search_outlet.",
        },
        includeSpecs: {
          type: "boolean",
          description: "Include specification dt/dd pairs from the page. Default true.",
        },
      },
      required: ["url"],
      async execute({ url, includeSpecs = true }) {
        const abs = absGiganttiUrl(url);
        if (!abs || !new URL(abs).pathname.startsWith("/product/")) {
          return { error: "url must be a https://www.gigantti.fi/product/... URL or /product/... path." };
        }
        const path = new URL(abs).pathname;
        const doc = parseHtml(await getHtml(path));
        const ld = parseProductJsonLd(doc);
        if (!ld) {
          throw new Error("Could not find Product JSON-LD on the Gigantti.fi product page.");
        }
        const offers = Array.isArray(ld.offers) ? ld.offers : ld.offers ? [ld.offers] : [];
        const publicOffer =
          offers.find((o) => o.eligibleCustomerType?.["@id"] === "https://schema.org/Public") ??
          offers[0] ??
          null;
        const incVatTexts = [...doc.querySelectorAll("span.inc-vat")].map((el) =>
          normalizeSpace(el.textContent),
        );
        const normalPriceText = incVatTexts.find((t) => /Hinta uutena/i.test(t));
        const normalPrice = normalPriceText ? parseEuro(normalPriceText) : null;
        const tabPanelText = normalizeSpace(doc.querySelector('[role="tabpanel"]')?.textContent ?? "");
        const pickupMatch = tabPanelText.match(/(\d+)\s+myymälässä/i);
        const specs = {};
        if (includeSpecs) {
          for (const dt of doc.querySelectorAll("dl dt")) {
            const key = normalizeSpace(dt.textContent);
            const dd = dt.nextElementSibling?.tagName === "DD" ? dt.nextElementSibling : null;
            const value = normalizeSpace(dd?.textContent);
            if (key && value && !(key in specs)) specs[key] = value;
          }
        }
        return {
          sku: ld.sku ?? skuFromUrl(path),
          name: ld.name ?? null,
          brand: typeof ld.brand === "object" ? (ld.brand?.name ?? null) : (ld.brand ?? null),
          gtin: ld.gtin ?? null,
          mpn: ld.mpn ?? null,
          price: publicOffer?.price !== undefined ? parseEuro(publicOffer.price) : null,
          ...(normalPrice !== null && { normalPrice }),
          currency: publicOffer?.priceCurrency ?? "EUR",
          itemCondition: ld.itemCondition ?? null,
          availability: publicOffer?.availability ?? null,
          pickupStoreCount: pickupMatch ? Number(pickupMatch[1]) : null,
          description: ld.description ?? null,
          ...(includeSpecs && { specs }),
          url: ld.url ?? abs,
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
