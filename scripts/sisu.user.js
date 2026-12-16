// ==UserScript==
// @name         WebMCP for Sisu
// @namespace    https://github.com/Jaakkonen/webmcp-userscripts
// @version      0.1.0
// @description  Read-only WebMCP tools for your own studies in Sisu: enrolments, attainments, study rights, plans and schedule.
// @license      MIT
// @match        https://sisu.aalto.fi/student/*
// @updateURL    https://raw.githubusercontent.com/Jaakkonen/webmcp-userscripts/main/scripts/sisu.user.js
// @downloadURL  https://raw.githubusercontent.com/Jaakkonen/webmcp-userscripts/main/scripts/sisu.user.js
// @grant        none
// @noframes
// ==/UserScript==

(() => {
  "use strict";
  const context = document.modelContext;
  if (!context?.registerTool) {
    console.warn("[WebMCP for Sisu] this browser has no document.modelContext");
    return;
  }

  // Sisu's frontend trades the login cookie for a short-lived bearer token at
  // /ori/preauth and repeats that on 401 or 419. Do the same.
  let token;
  async function authenticate() {
    const response = await fetch("/ori/preauth", { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error("Not signed in to Sisu. Sign in in the browser tab, then try again.");
    token = (await response.json()).authToken;
  }
  async function get(path, retried = false) {
    if (!token) await authenticate();
    const response = await fetch(path, {
      headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
    });
    if ((response.status === 401 || response.status === 419) && !retried) {
      token = undefined;
      return get(path, true);
    }
    if (!response.ok) throw new Error(`Sisu answered HTTP ${response.status} for ${path.split("?")[0]}`);
    return response.json();
  }

  // Own records refer to courses, modules and educations by id only.
  async function byId(resource, ids) {
    const unique = [...new Set(ids.filter(Boolean))];
    const found = new Map();
    for (let i = 0; i < unique.length; i += 30) {
      const query = unique.slice(i, i + 30).map((id) => `id=${encodeURIComponent(id)}`).join("&");
      for (const item of await get(`/kori/api/${resource}?${query}`)) found.set(item.id, item);
    }
    return found;
  }

  const text = (value, language) =>
    value && typeof value === "object"
      ? (value[language] ?? value.en ?? value.fi ?? value.sv ?? null)
      : (value ?? null);
  const course = (unit, language) =>
    unit && { code: unit.code, name: text(unit.name, language), credits: unit.credits };

  const language = {
    type: "string",
    enum: ["en", "fi", "sv"],
    description: "Language of names. Default en.",
  };
  const date = (description) => ({ type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description });

  // Every tool builds its result field by field, so that names, student
  // numbers and person ids in Sisu's records never leave the page.
  const tools = [
    {
      name: "sisu_get_enrolments",
      description: "The signed-in student's course enrolments in Sisu, newest course first.",
      properties: {
        state: {
          type: "string",
          description: "Only this state, e.g. ENROLLED, NOT_ENROLLED, REJECTED, ABORTED_BY_STUDENT.",
        },
        language,
      },
      async execute({ state, language = "en" }) {
        const enrolments = (await get("/ilmo/api/my-enrolments")).filter((e) => !state || e.state === state);
        const [units, realisations] = await Promise.all([
          byId("course-units", enrolments.map((e) => e.courseUnitId)),
          byId("course-unit-realisations", enrolments.map((e) => e.courseUnitRealisationId)),
        ]);
        const result = enrolments.map((e) => {
          const realisation = realisations.get(e.courseUnitRealisationId);
          return {
            course: course(units.get(e.courseUnitId), language),
            realisation: text(realisation?.name, language),
            period: realisation?.activityPeriod ?? null,
            state: e.state,
            enrolledAt: e.enrolmentDateTime,
          };
        });
        result.sort((a, b) => (b.period?.startDate ?? "").localeCompare(a.period?.startDate ?? ""));
        return { enrolments: result };
      },
    },
    {
      name: "sisu_get_attainments",
      description: "The signed-in student's completed studies in Sisu with grades and credits, newest first.",
      properties: {
        from: date("Only attainments on or after this date (YYYY-MM-DD)."),
        includeParts: {
          type: "boolean",
          description: "Also list parts of courses, such as a separate exam or exercises. Default false.",
        },
        language,
      },
      async execute({ from, includeParts = false, language = "en" }) {
        const attainments = (await get("/ori/api/my-attainments")).filter(
          (a) =>
            !a.misregistration &&
            (includeParts || a.type !== "AssessmentItemAttainment") &&
            (!from || (a.attainmentDate ?? "") >= from),
        );
        const [units, modules, scales] = await Promise.all([
          byId("course-units", attainments.map((a) => a.courseUnitId)),
          byId("modules", attainments.map((a) => a.moduleId)),
          get("/kori/api/grade-scales"),
        ]);
        const grades = new Map(scales.map((scale) => [scale.id, scale.grades]));
        const result = attainments.map((a) => {
          const subject = units.get(a.courseUnitId) ?? modules.get(a.moduleId) ?? a;
          const grade = grades.get(a.gradeScaleId)?.find((g) => g.localId === a.gradeId);
          return {
            type: a.type,
            code: subject.code ?? null,
            name: text(subject.name, language),
            credits: a.credits,
            grade: text(grade?.abbreviation, language),
            state: a.state,
            date: a.attainmentDate,
            primary: a.primary,
          };
        });
        result.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
        return { attainments: result };
      },
    },
    {
      name: "sisu_get_study_rights",
      description: "The signed-in student's study rights (degree programmes) in Sisu with validity and term registrations.",
      properties: { language },
      async execute({ language = "en" }) {
        const rights = await get("/ori/api/study-rights/own");
        const educations = await byId("educations", rights.map((r) => r.educationId));
        return {
          studyRights: rights.map((r) => ({
            education: text(educations.get(r.educationId)?.name, language),
            state: r.state,
            valid: r.valid,
            studyStartDate: r.studyStartDate,
            termRegistrations: (r.termRegistrations ?? []).map((t) => ({
              term: t.studyTerm,
              type: t.termRegistrationType,
            })),
          })),
        };
      },
    },
    {
      name: "sisu_get_study_plans",
      description: "The signed-in student's study plans in Sisu with their modules and courses. Returns each degree's primary plan unless all is true.",
      properties: {
        all: { type: "boolean", description: "Return every plan, not only the primary ones. Default false." },
        language,
      },
      async execute({ all = false, language = "en" }) {
        const plans = (await get("/osuva/api/my-plans")).filter((p) => all || p.primary);
        // A plan's root is an education, which the module endpoint answers with 404.
        const roots = new Set(plans.map((p) => p.rootId));
        const moduleIds = plans.flatMap((p) => p.moduleSelections.map((s) => s.moduleId));
        const [units, modules, educations] = await Promise.all([
          byId("course-units", plans.flatMap((p) => p.courseUnitSelections.map((s) => s.courseUnitId))),
          byId("modules", moduleIds.filter((id) => !roots.has(id))),
          byId("educations", [...roots]),
        ]);
        const moduleName = (id) => text((modules.get(id) ?? educations.get(id))?.name, language);
        return {
          plans: plans.map((p) => ({
            name: p.name,
            primary: p.primary,
            education: moduleName(p.rootId),
            modules: p.moduleSelections.filter((s) => s.moduleId !== p.rootId).map((s) => ({
              name: moduleName(s.moduleId),
              parent: moduleName(s.parentModuleId),
            })),
            courses: p.courseUnitSelections.map((s) => ({
              ...course(units.get(s.courseUnitId), language),
              module: moduleName(s.parentModuleId),
              plannedPeriods: s.plannedPeriods,
              replacedByAnother: (s.substitutedBy ?? []).length > 0,
            })),
          })),
        };
      },
    },
    {
      name: "sisu_get_schedule",
      description: "The signed-in student's teaching events and exams in Sisu between two dates, in time order.",
      properties: {
        startDate: date("First day, YYYY-MM-DD."),
        endDate: date("Last day, YYYY-MM-DD."),
        language,
      },
      required: ["startDate", "endDate"],
      async execute({ startDate, endDate, language = "en" }) {
        const series = await get(
          `/ilmo/api/my-study-events?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`,
        );
        const [realisations, locations] = await Promise.all([
          byId("course-unit-realisations", series.map((s) => s.primaryCourseUnitRealisationId)),
          byId("locations", series.flatMap((s) => s.locationIds ?? [])),
        ]);
        const events = series.flatMap((s) =>
          (s.events ?? [])
            // The service returns whole series; keep the days asked for.
            .filter((e) => !e.excluded && e.start.slice(0, 10) >= startDate && e.start.slice(0, 10) <= endDate)
            .map((e) => ({
              start: e.start,
              end: e.end,
              course: text(realisations.get(s.primaryCourseUnitRealisationId)?.name, language),
              event: text(s.name, language),
              locations: (e.irregularLocationIds ?? s.locationIds ?? [])
                .map((id) => text(locations.get(id)?.name, language))
                .filter(Boolean),
              cancelled: e.cancelled,
              notice: text(e.notice, language),
            })),
        );
        events.sort((a, b) => a.start.localeCompare(b.start));
        return { events };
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
