import { expect, test } from "bun:test";

// Run a userscript against a fake page and return its tools by name.
async function load(file, { routes, scripts = [] }) {
  const tools = {};
  const requests = [];
  const fetch = async (path, init = {}) => {
    requests.push({ path, ...init });
    const [status, body] = routes(path, init, requests);
    return { ok: status < 400, status, json: async () => body };
  };
  const document = { scripts, modelContext: { registerTool: (tool) => { tools[tool.name] = tool; } } };
  const source = await Bun.file(new URL(`../scripts/${file}`, import.meta.url)).text();
  new Function("document", "fetch", source)(document, fetch);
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
