// Investigator check-ins, the dashboard kit tracker and kit push metadata.
// Synthetic data only.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeKits,
  deriveCasesFromDigests,
  deriveKitAlerts,
  flattenKits,
  buildKitTracker,
  nextNotificationDeadline,
  deriveCheckins,
  checkinTone,
  daysSince,
  CHECKIN_DEFAULTS,
  localYmd,
} from "../data/derive";
import { cleanThresholds } from "../data/prefs";
import { buildKitSection } from "../reports/kits";
import type { CaseKit, KitDeadline, SakKit } from "../types";

const NOW = new Date(2026, 5, 10, 12, 0, 0); // 10 June 2026, local noon

function iso(daysAgo: number): string {
  return new Date(NOW.getTime() - daysAgo * 86400000).toISOString();
}

function dl(rule: string, due: string, over: Partial<KitDeadline> = {}): KitDeadline {
  return { rule, label: rule, due, state: "ok", late: false, info: false, ...over };
}

function caseKit(over: Partial<CaseKit> = {}): CaseKit {
  const base: SakKit = {
    kitRef: "CoSAK 24-0001",
    cosakNumber: "24-0001",
    propertyBarcode: "PB-100",
    lab: "CBI Forensic Laboratory - Denver",
    status: "Submitted to Laboratory",
    location: "At Lab",
    reporting: "Law enforcement report",
    dates: {},
    deadlines: [],
    lastNotified: null,
    notificationCount: 0,
    notifications: [],
    dateAdded: "",
    caseCreated: "",
    pushedAt: "",
    investigator: "Det. Synthetic Alpha",
    destroyed: false,
    awaitingResults: false,
  };
  return { ...base, caseNumber: "SYN-100", caseState: "Open", ...over };
}

function delivery(dtype: string, from: string, sentAt: string, extra: Record<string, any> = {}) {
  return { id: `${dtype}-${from}-${sentAt}`, dtype, from, fromDeviceId: `dev-${from}`, sentAt, manifest: {}, body: {}, ...extra };
}

// ---------------------------------------------------------------------------
// Kit tracking fields
// ---------------------------------------------------------------------------

test("normalizeKits keeps notification labels only, newest first, and drops extra keys", () => {
  const [k] = normalizeKits([
    {
      kitRef: "CoSAK 24-0002",
      dateAdded: "2026-05-01",
      caseCreated: "2026-04-30",
      notifications: [
        { date: "2026-03-01", kind: "Status update (90-day)", method: "Phone call", outcome: "Reached victim", note: "free text", victimName: "Jane Example" },
        { date: "2026-05-30", kind: "Results notification", method: "Email" },
        { note: "free text only" },
        "not an object",
      ],
    },
  ]) as SakKit[];
  assert.equal(k.dateAdded, "2026-05-01");
  assert.equal(k.caseCreated, "2026-04-30");
  assert.equal(k.notifications.length, 2);
  assert.equal(k.notifications[0].date, "2026-05-30");
  assert.equal(k.notifications[0].outcome, "");
  assert.deepEqual(Object.keys(k.notifications[1]).sort(), ["date", "kind", "method", "outcome"]);
  const json = JSON.stringify(k);
  assert.ok(!json.includes("free text") && !json.includes("Jane Example"));
});

test("normalizeKits rejects bad tracking dates and caps the notification list", () => {
  const many = Array.from({ length: 80 }, (_, i) => ({ date: "2026-01-01", kind: `K${i}` }));
  const [k] = normalizeKits([{ dateAdded: "2026-13-40", caseCreated: "soon", notifications: many }]) as SakKit[];
  assert.equal(k.dateAdded, "");
  assert.equal(k.caseCreated, "");
  assert.equal(k.notifications.length, 50);
});

test("kit pushedAt comes from the delivery time, not from the payload", () => {
  const cases = deriveCasesFromDigests([
    {
      id: "d1", dtype: "caseStatus", from: "Det. Synthetic Alpha", fromDeviceId: "dev-a",
      sentAt: "2026-06-08T15:00:00.000Z",
      body: { rows: [{ caseNumber: "SYN-1", assignee: "Det. Synthetic Alpha", state: "Open", kits: [{ kitRef: "CoSAK 1", pushedAt: "2030-01-01T00:00:00.000Z" }] }] },
    },
  ] as any);
  const kits = flattenKits(cases);
  assert.equal(kits.length, 1);
  assert.equal(kits[0].pushedAt, "2026-06-08T15:00:00.000Z");
});

test("kit alerts say which push they are as of", () => {
  const pushed = "2026-06-08T15:00:00.000Z";
  const cases: any[] = [
    { caseNumber: "SYN-1", detective: "Det. Synthetic Alpha", state: "Open", kits: [caseKit({ pushedAt: pushed, deadlines: [dl("notify90", "2026-06-01")] })] },
  ];
  const [a] = deriveKitAlerts(cases, NOW);
  assert.ok(a.detail.includes(`as of push ${localYmd(new Date(pushed))}`), a.detail);
  const [b] = deriveKitAlerts([{ ...cases[0], kits: [caseKit({ deadlines: [dl("notify90", "2026-06-01")] })] }], NOW);
  assert.ok(!b.detail.includes("as of push"));
});

test("the Kit Compliance list carries the push day", () => {
  const s = buildKitSection([caseKit({ pushedAt: "2026-06-08T15:00:00.000Z" }), caseKit({ kitRef: "CoSAK 2" })], NOW);
  const days = s.all.map((r) => r.pushedAt).sort();
  assert.deepEqual(days, [localYmd(new Date("2026-06-08T15:00:00.000Z")), "—"].sort());
});

// ---------------------------------------------------------------------------
// Kit tracker card
// ---------------------------------------------------------------------------

test("nextNotificationDeadline picks the earliest open victim notification", () => {
  const k = caseKit({
    deadlines: [
      dl("submit21", "2026-05-01"),
      dl("notify90", "2026-07-01"),
      dl("resultsNotify", "2026-06-20"),
      dl("destruction60", "2026-06-01", { state: "met" }),
      dl("lab180", "2026-06-05", { info: true }),
    ],
  });
  assert.equal(nextNotificationDeadline(k)?.rule, "resultsNotify");
  assert.equal(nextNotificationDeadline(caseKit({ deadlines: [dl("submit21", "2026-05-01")] })), null);
});

test("buildKitTracker orders overdue, due soon, the rest by next notification, destroyed last", () => {
  const rows = buildKitTracker(
    [
      caseKit({ caseNumber: "C-REST-LATE", deadlines: [dl("notify90", "2026-12-01")] }),
      caseKit({ caseNumber: "C-DESTROYED", destroyed: true, dates: { destroyed: "2026-05-01" } }),
      caseKit({ caseNumber: "C-SOON", deadlines: [dl("notify90", "2026-06-15", { state: "dueSoon" })] }),
      caseKit({ caseNumber: "C-OVERDUE", deadlines: [dl("notify90", "2026-06-01")] }),
      caseKit({ caseNumber: "C-REST-EARLY", deadlines: [dl("notify90", "2026-09-01")] }),
      caseKit({ caseNumber: "C-NONE" }),
    ],
    NOW
  );
  assert.deepEqual(
    rows.map((r) => r.caseNumber),
    ["C-OVERDUE", "C-SOON", "C-REST-EARLY", "C-REST-LATE", "C-NONE", "C-DESTROYED"]
  );
  assert.equal(rows[0].nextNotifyState, "overdue");
  assert.equal(rows[4].nextNotify, null);
  assert.equal(rows[0].detective, "Det. Synthetic Alpha");
});

test("buildKitTracker row keys are unique even for the same kit ref", () => {
  const rows = buildKitTracker([caseKit(), caseKit()], NOW);
  assert.notEqual(rows[0].key, rows[1].key);
});

// ---------------------------------------------------------------------------
// Investigator check-ins
// ---------------------------------------------------------------------------

test("deriveCheckins: one row per investigator with latest stats and digest times", () => {
  const list = deriveCheckins([
    delivery("stats", "Det. Synthetic Alpha", iso(10)),
    delivery("stats", "Det. Synthetic Alpha", iso(2)),
    delivery("caseStatus", "Det. Synthetic Alpha", iso(9), {
      manifest: { kitsShared: true, kitCount: 3 },
      body: { rows: [{ caseNumber: "A" }, { caseNumber: "B" }] },
    }),
    delivery("caseStatus", "Det. Synthetic Beta", iso(1), { body: { rows: [{ caseNumber: "C", kits: [{}] }] } }),
    delivery("opsPlan", "Det. Synthetic Gamma", iso(0)),
  ]);
  assert.equal(list.length, 2, "ops plans are not check-ins");
  const a = list.find((c) => c.name === "Det. Synthetic Alpha")!;
  assert.equal(a.lastStats, iso(2));
  assert.equal(a.lastCaseStatus, iso(9));
  assert.equal(a.oldest, iso(9));
  assert.equal(a.newest, iso(2));
  assert.equal(a.kitsShared, true);
  assert.equal(a.kitCount, 3);
  assert.equal(a.caseCount, 2);
  const b = list.find((c) => c.name === "Det. Synthetic Beta")!;
  assert.equal(b.lastStats, "");
  assert.equal(b.kitsShared, false, "kit sharing off unless the manifest says so");
  assert.equal(b.kitCount, 0);
  assert.equal(list[0].name, "Det. Synthetic Alpha", "stalest first");
});

test("deriveCheckins uses the newest digest for kit sharing", () => {
  const [c] = deriveCheckins([
    delivery("caseStatus", "Det. Synthetic Alpha", iso(5), { manifest: { kitsShared: true, kitCount: 4 } }),
    delivery("caseStatus", "Det. Synthetic Alpha", iso(1), { manifest: {} }),
  ]);
  assert.equal(c.lastCaseStatus, iso(1));
  assert.equal(c.kitsShared, false);
});

test("deriveCheckins ignores junk", () => {
  assert.deepEqual(deriveCheckins(null as any), []);
  assert.deepEqual(deriveCheckins([null, { dtype: "stats", from: "X" }, delivery("stats", "Y", "not a date")] as any), []);
});

test("checkinTone: amber at 7 days, red at 14 by default; red when never pushed", () => {
  const c = (daysAgo: number) => ({
    name: "x", lastStats: iso(daysAgo), lastCaseStatus: iso(daysAgo), oldest: iso(daysAgo), newest: iso(daysAgo),
    kitsShared: false, kitCount: 0, caseCount: 0,
  });
  assert.deepEqual(CHECKIN_DEFAULTS, { amber: 7, red: 14 });
  assert.equal(checkinTone(c(6), CHECKIN_DEFAULTS, NOW), "ok");
  assert.equal(checkinTone(c(7), CHECKIN_DEFAULTS, NOW), "amber");
  assert.equal(checkinTone(c(13), CHECKIN_DEFAULTS, NOW), "amber");
  assert.equal(checkinTone(c(14), CHECKIN_DEFAULTS, NOW), "red");
  assert.equal(checkinTone(c(3), { amber: 2, red: 5 }, NOW), "amber");
  assert.equal(checkinTone({ ...c(0), oldest: "" }, CHECKIN_DEFAULTS, NOW), "red");
});

test("daysSince is whole days and never negative", () => {
  assert.equal(daysSince(iso(3), NOW), 3);
  assert.equal(daysSince(iso(-2), NOW), 0);
  assert.equal(daysSince("", NOW), 0);
});

test("cleanThresholds clamps and keeps red after amber", () => {
  assert.deepEqual(cleanThresholds(null), { amber: 7, red: 14 });
  assert.deepEqual(cleanThresholds({ amber: 3, red: 10 }), { amber: 3, red: 10 });
  assert.deepEqual(cleanThresholds({ amber: 10, red: 5 }), { amber: 10, red: 11 });
  assert.deepEqual(cleanThresholds({ amber: 0, red: 999 }), { amber: 7, red: 14 });
  assert.deepEqual(cleanThresholds({ amber: "5", red: "x" }), { amber: 5, red: 14 });
});
