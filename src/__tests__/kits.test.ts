// Kit Compliance tests. Synthetic data only (SYN-*, "CoSAK 24-0001", a fictional lab).
// Run: npm test

import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeKits, deriveCasesFromDigests, deriveKitAlerts, kitStats, flattenKits, localYmd } from "../data/derive";
import { buildKitSection } from "../reports/kits";
import { buildReportPayload } from "../reports/payload";
import { renderReportHtml } from "../reports/html";
import { renderReportPdf } from "../reports/generate";
import { resolveScope } from "../reports/scope";
import { emptyPeriodMetrics } from "../data/periods";
import type { CaseKit, CaseStatus, SakKit } from "../types";

// Fixed "today" for every date-dependent assertion: 10 June 2026, local noon.
const NOW = new Date(2026, 5, 10, 12, 0, 0);
const TODAY = localYmd(NOW);

function rawKit(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kitRef: "CoSAK 24-0001",
    cosakNumber: "24-0001",
    propertyBarcode: "PB-100",
    lab: "CBI Forensic Laboratory - Denver",
    status: "Submitted to Laboratory",
    location: "At Lab",
    reporting: "Law enforcement report",
    dates: { agencyReceived: "2026-05-01", labSubmitted: "2026-05-05" },
    deadlines: [
      { rule: "submit21", label: "Submit to lab", due: "2026-05-22", state: "met", late: false, info: false },
      { rule: "notify90", label: "Victim status update", due: "2026-06-20", state: "ok", late: false, info: false },
    ],
    lastNotified: { date: "2026-03-01", method: "phone" },
    notificationCount: 2,
    ...over,
  };
}

function kit(over: Partial<SakKit> = {}): SakKit {
  return {
    kitRef: "CoSAK 24-0001",
    cosakNumber: "24-0001",
    propertyBarcode: "PB-100",
    lab: "CBI Forensic Laboratory - Denver",
    status: "Submitted to Laboratory",
    location: "At Lab",
    reporting: "Law enforcement report",
    dates: { agencyReceived: "2026-05-01", labSubmitted: "2026-05-05" },
    deadlines: [],
    lastNotified: null,
    notificationCount: 0,
    notifications: [],
    dateAdded: "",
    caseCreated: "",
    pushedAt: "",
    investigator: "Det. Synthetic Alpha",
    destroyed: false,
    awaitingResults: true,
    ...over,
  };
}

function caseKit(over: Partial<CaseKit> = {}): CaseKit {
  return { ...kit(), caseNumber: "SYN-100", caseState: "Open", ...over };
}

function digest(sender: string, sentAt: string, rows: unknown[]) {
  return { id: `d-${sender}`, from: sender, fromDeviceId: `dev-${sender}`, sentAt, dtype: "caseStatus", body: { rows } };
}

// ---------------------------------------------------------------------------
// normalizeKits
// ---------------------------------------------------------------------------

test("normalizeKits keeps only the known fields and drops PII-looking extras", () => {
  const raw = rawKit({
    victimName: "Jane Example",
    email: "jane@example.invalid",
    phone: "555-0100",
    facility: "Synthetic Clinic",
    kitNotes: "free text",
    notifyNotes: "free text",
    secret: "x",
  });
  const [out] = normalizeKits([raw], "Det. Synthetic Alpha") as SakKit[];
  const keys = Object.keys(out).sort();
  assert.deepEqual(keys, [
    "awaitingResults",
    "caseCreated",
    "cosakNumber",
    "dateAdded",
    "dates",
    "deadlines",
    "destroyed",
    "investigator",
    "lab",
    "lastNotified",
    "location",
    "notificationCount",
    "notifications",
    "propertyBarcode",
    "pushedAt",
    "reporting",
    "status",
    "kitRef",
  ].sort());
  const json = JSON.stringify(out);
  for (const bad of ["Jane Example", "jane@example", "555-0100", "Synthetic Clinic", "free text"]) {
    assert.ok(!json.includes(bad), `leaked: ${bad}`);
  }
});

test("normalizeKits rejects unknown deadline states and impossible or missing dates", () => {
  const raw = rawKit({
    dates: { agencyReceived: "2026-02-31", labSubmitted: "2026-05-05", collected: "not a date" },
    deadlines: [
      { rule: "notify90", label: "Bad state", due: "2026-06-20", state: "bogus" },
      { rule: "notify90", label: "No due", state: "ok" },
      { rule: "notify90", label: "Good", due: "2026-06-20", state: "dueSoon" },
    ],
  });
  const [out] = normalizeKits([raw]) as SakKit[];
  assert.equal(out.dates.agencyReceived, undefined, "2026-02-31 is not a real date");
  assert.equal(out.dates.collected, undefined);
  assert.equal(out.dates.labSubmitted, "2026-05-05");
  assert.deepEqual(out.deadlines.map((d) => d.label), ["Good"]);
});

test("normalizeKits caps long strings, counts, and kits per case", () => {
  const long = "x".repeat(500);
  const [out] = normalizeKits([rawKit({ kitRef: long, lab: long, notificationCount: 99999 })]) as SakKit[];
  assert.equal(out.kitRef.length, 80);
  assert.equal(out.lab.length, 120);
  assert.equal(out.notificationCount, 9999);

  const many = Array.from({ length: 60 }, (_, i) => rawKit({ kitRef: `CoSAK 24-${i}` }));
  assert.equal((normalizeKits(many) as SakKit[]).length, 50);
});

test("normalizeKits returns undefined for a missing or non-list field", () => {
  assert.equal(normalizeKits(undefined), undefined);
  assert.equal(normalizeKits("nope"), undefined);
  assert.deepEqual(normalizeKits([]), []);
});

// ---------------------------------------------------------------------------
// Aggregation across investigators
// ---------------------------------------------------------------------------

test("kits from two investigators on different cases are both kept", () => {
  const cases = deriveCasesFromDigests([
    digest("Det. Synthetic Alpha", "2026-06-09T09:00:00Z", [
      { caseNumber: "SYN-100", assignee: "Det. Synthetic Alpha", state: "Open", kits: [rawKit({ kitRef: "CoSAK 24-0001" })] },
    ]),
    digest("Det. Synthetic Bravo", "2026-06-09T10:00:00Z", [
      { caseNumber: "SYN-200", assignee: "Det. Synthetic Bravo", state: "Open", kits: [rawKit({ kitRef: "CoSAK 24-0002", cosakNumber: "24-0002", propertyBarcode: "PB-200" })] },
    ]),
  ]);
  const kits = flattenKits(cases);
  assert.equal(kits.length, 2);
  assert.deepEqual(kits.map((k) => k.investigator).sort(), ["Det. Synthetic Alpha", "Det. Synthetic Bravo"]);
});

test("the same case from two investigators keeps the row and unions their kits, deduped by kitRef", () => {
  const cases = deriveCasesFromDigests([
    // Newest push first: Alpha holds CoSAK 24-0001 (fresh copy).
    digest("Det. Synthetic Alpha", "2026-06-09T10:00:00Z", [
      { caseNumber: "SYN-100", assignee: "Det. Synthetic Alpha", state: "Open", kits: [rawKit({ kitRef: "CoSAK 24-0001", notificationCount: 5 })] },
    ]),
    // Older push from Bravo: same case, same kit (stale), plus a second kit.
    digest("Det. Synthetic Bravo", "2026-06-08T10:00:00Z", [
      {
        caseNumber: "syn-100",
        assignee: "Det. Synthetic Bravo",
        state: "Open",
        kits: [
          rawKit({ kitRef: "CoSAK 24-0001", notificationCount: 1 }),
          rawKit({ kitRef: "CoSAK 24-0003", cosakNumber: "24-0003", propertyBarcode: "PB-300" }),
        ],
      },
    ]),
  ]);
  assert.equal(cases.length, 1);
  const kits = cases[0].kits ?? [];
  assert.deepEqual(kits.map((k) => k.kitRef), ["CoSAK 24-0001", "CoSAK 24-0003"]);
  assert.equal(kits[0].notificationCount, 5, "newest push wins for a duplicated kit");
  assert.equal(kits[1].investigator, "Det. Synthetic Bravo");
});

test("kits with no kitRef are not collapsed into each other", () => {
  const cases = deriveCasesFromDigests([
    digest("Det. Synthetic Alpha", "2026-06-09T10:00:00Z", [
      {
        caseNumber: "SYN-100",
        assignee: "Det. Synthetic Alpha",
        kits: [rawKit({ kitRef: "" }), rawKit({ kitRef: "" })],
      },
    ]),
  ]);
  assert.equal(cases[0].kits?.length, 2);
});

// ---------------------------------------------------------------------------
// Alerts, stats, flags
// ---------------------------------------------------------------------------

function caseWith(kits: SakKit[]): CaseStatus {
  return {
    caseNumber: "SYN-100",
    detective: "Det. Synthetic Alpha",
    state: "Open",
    caseType: "—",
    description: "",
    openedDate: "",
    ageDays: 0,
    lastActivity: "",
    lastActivityKind: "New Case",
    lastActivityDate: "",
    kits,
  };
}

const overdueKit = kit({
  kitRef: "CoSAK 24-0010",
  deadlines: [{ rule: "notify90", label: "Victim status update", due: "2026-06-01", state: "ok", late: false, info: false }],
});
const dueSoonKit = kit({
  kitRef: "CoSAK 24-0011",
  deadlines: [{ rule: "notify90", label: "Victim status update", due: "2026-06-20", state: "dueSoon", late: false, info: false }],
});
const metKit = kit({
  kitRef: "CoSAK 24-0012",
  deadlines: [{ rule: "submit21", label: "Submit to lab", due: "2026-05-01", state: "met", late: false, info: false }],
});
const infoKit = kit({
  kitRef: "CoSAK 24-0013",
  deadlines: [{ rule: "lab180", label: "Lab 180-day target", due: "2026-01-01", state: "overdue", late: false, info: true }],
});
const closedKit = kit({
  kitRef: "CoSAK 24-0014",
  destroyed: true,
  awaitingResults: false,
  dates: { destroyed: "2026-04-01" },
  deadlines: [{ rule: "destruction60", label: "Destruction", due: "2026-03-01", state: "closed", late: false, info: false }],
});

test("deriveKitAlerts raises overdue as critical and due-soon as warning", () => {
  const alerts = deriveKitAlerts([caseWith([overdueKit, dueSoonKit])], NOW);
  assert.equal(alerts.length, 2);
  assert.equal(alerts[0].severity, "critical");
  assert.match(alerts[0].detail, /9 days late/);
  assert.equal(alerts[1].severity, "warning");
  assert.match(alerts[1].detail, /in 10 days/);
  assert.ok(alerts.every((a) => a.category === "Kit Compliance"));
});

test("deriveKitAlerts excludes met, closed and information-only deadlines", () => {
  const alerts = deriveKitAlerts([caseWith([metKit, infoKit, closedKit])], NOW);
  assert.equal(alerts.length, 0);
});

test("deriveKitAlerts ids are stable across re-derivation", () => {
  const a = deriveKitAlerts([caseWith([overdueKit])], NOW).map((x) => x.id);
  const b = deriveKitAlerts([caseWith([overdueKit])], NOW).map((x) => x.id);
  assert.deepEqual(a, b);
});

test("kitStats counts open, overdue, due within 30 days, awaiting and destroyed", () => {
  const s = kitStats([overdueKit, dueSoonKit, metKit, infoKit, closedKit], NOW);
  assert.equal(s.kits, 5);
  assert.equal(s.destroyed, 1);
  assert.equal(s.open, 4);
  assert.equal(s.overdue, 1);
  assert.equal(s.dueSoon, 1, "the 20-June deadline is within 30 days of 10 June");
  assert.equal(s.awaitingResults, 4, "destroyed kits are never awaiting results");
});

// ---------------------------------------------------------------------------
// Report section builder and renderers
// ---------------------------------------------------------------------------

test("buildKitSection lists overdue first and omits information-only deadlines", () => {
  const section = buildKitSection(
    [
      { ...caseKit({ kitRef: "CoSAK 24-0011" }), deadlines: dueSoonKit.deadlines },
      { ...caseKit({ kitRef: "CoSAK 24-0010" }), deadlines: overdueKit.deadlines },
      { ...caseKit({ kitRef: "CoSAK 24-0013", caseNumber: "SYN-300" }), deadlines: infoKit.deadlines },
    ],
    NOW
  );
  assert.equal(section.today, TODAY);
  assert.deepEqual(section.open.map((r) => r.kitRef), ["CoSAK 24-0010", "CoSAK 24-0011"]);
  assert.equal(section.open[0].state, "overdue");
  assert.equal(section.all[0].kitRef, "CoSAK 24-0010", "overdue kit leads the all-kits table");
  assert.equal(section.all.length, 3);
});

test("buildKitSection puts destroyed kits last", () => {
  const section = buildKitSection(
    [
      { ...caseKit({ kitRef: "CoSAK 24-0014", caseNumber: "SYN-400" }), ...closedKit, destroyed: true },
      { ...caseKit({ kitRef: "CoSAK 24-0011" }), deadlines: dueSoonKit.deadlines },
    ],
    NOW
  );
  assert.equal(section.all[section.all.length - 1].kitRef, "CoSAK 24-0014");
});

test("the kits report section renders in HTML with hostile text escaped", () => {
  const hostile = caseKit({ kitRef: "<img src=x onerror=alert(1)>", caseNumber: "SYN-500", deadlines: overdueKit.deadlines });
  const payload = buildReportPayload({
    kind: "kits",
    scope: resolveScope({ mode: "preset", preset: "allTime", start: "", end: "" }, emptyPeriodMetrics().labels, NOW),
    filters: { investigators: [], states: [] },
    supervisor: { name: "Supervisor Synthetic" },
    periods: emptyPeriodMetrics(),
    metricKeys: [],
    cases: [caseWith([]), { ...caseWith([]), caseNumber: "SYN-500", kits: [hostile] }],
    workload: [],
    breakdown: [],
    totalCases: 2,
    opsPending: [],
    opsSigned: [],
  });
  assert.deepEqual(payload.sections, ["kits"]);
  assert.equal(payload.kits.summary.kits, 1);
  const html = renderReportHtml(payload);
  assert.ok(html.includes('id="sec-kits"'));
  assert.ok(html.includes("Kit Compliance"));
  assert.ok(!html.includes("<img src=x"), "kit reference must be escaped");
  assert.ok(html.includes("&lt;img src=x"));
});

test("the kits report section produces a PDF", async () => {
  const payload = buildReportPayload({
    kind: "kits",
    scope: resolveScope({ mode: "preset", preset: "allTime", start: "", end: "" }, emptyPeriodMetrics().labels, NOW),
    filters: { investigators: ["Det. Synthetic Alpha"], states: [] },
    supervisor: {},
    periods: emptyPeriodMetrics(),
    metricKeys: [],
    cases: [{ ...caseWith([overdueKit, dueSoonKit]), detective: "Det. Synthetic Alpha" }],
    workload: [],
    breakdown: [],
    totalCases: 1,
    opsPending: [],
    opsSigned: [],
  });
  assert.equal(payload.kits.all.length, 2);
  const bytes = await renderReportPdf(payload);
  assert.equal(Buffer.from(bytes.slice(0, 5)).toString("ascii"), "%PDF-");
});

test("the investigator filter narrows the kit section, the date scope does not", () => {
  const other: CaseStatus = { ...caseWith([]), caseNumber: "SYN-600", detective: "Det. Synthetic Bravo", kits: [overdueKit] };
  const base = {
    kind: "kits" as const,
    scope: resolveScope({ mode: "preset", preset: "month", start: "", end: "" }, emptyPeriodMetrics().labels, NOW),
    supervisor: {},
    periods: emptyPeriodMetrics(),
    metricKeys: [],
    cases: [caseWith([overdueKit]), other],
    workload: [],
    breakdown: [],
    totalCases: 2,
    opsPending: [],
    opsSigned: [],
  };
  assert.equal(buildReportPayload({ ...base, filters: { investigators: [], states: [] } }).kits.all.length, 2);
  assert.equal(
    buildReportPayload({ ...base, filters: { investigators: ["Det. Synthetic Bravo"], states: [] } }).kits.all.length,
    1
  );
});
