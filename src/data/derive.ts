// ---------------------------------------------------------------------------
// Delivery → Dashboard transforms.
//
// Investigator devices push compact snapshots whose shape is convenient for
// the *sender* (headline rows, byStatus counts, digest rows). The supervisor
// Dashboard renders a different, richer shape (Stats / CaseStatus). The LAN
// node is a pure router and does NOT reshape payloads, so the mapping lives
// here — the one seam that knows both contracts.
//
// Pushed stats body (from VIPER supervisor-link-ui buildStatsSnapshot):
//   { headline:[{label,value}], byStatus:[{label,count}], byType:[...],
//     investigator, badge }
// Pushed caseStatus body (buildCaseDigest):
//   { rows:[{caseNumber,label,state,risk,lastActivity,assignee}] }
// ---------------------------------------------------------------------------

import type {
  Stats,
  CaseStatus,
  CaseState,
  CaseNote,
  SharedTask,
  UpcomingTask,
  Metric,
  MetricKey,
  CaseBreakdownSlice,
  InvestigatorWorkload,
  OpsPlan,
  CaseReview,
  RiskLevel,
  TrendPoint,
  Alert,
  SakKit,
  KitDeadline,
  KitDeadlineState,
  KitDateField,
  CaseKit,
  KitNotification,
  InvestigatorCheckin,
} from "../types";
import { emptyPeriodMetrics, type PeriodMetrics } from "./periods";

/** Normalise an arbitrary risk/priority label to a dashboard RiskLevel. */
function toRiskLevel(raw: unknown): RiskLevel {
  const s = String(raw || "").toLowerCase();
  if (/high|critical|severe|1|priority/.test(s)) return "High Risk";
  if (/low|routine|3/.test(s)) return "Low Risk";
  return "Medium Risk";
}

/** Normalise an investigator status label to a dashboard CaseState. */
function toCaseState(raw: unknown): CaseState {
  const s = String(raw || "").toLowerCase();
  if (/transfer/.test(s)) return "Transferred";
  if (/clos|clear|arrest|adjud|inactiv/.test(s)) return "Closed";
  if (/ongoing|progress|pending|review/.test(s)) return "Ongoing";
  if (/open|active|new/.test(s)) return "Open";
  return "Ongoing";
}

/** Two-letter avatar initials from a display name. */
function initials(name: string): string {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "—";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

// ---------------------------------------------------------------------------
// Who sent this? — the single sender-identity rule for the whole file.
//
// Every "combine the unit's pushes" reducer below has to answer one question:
// are these two deliveries from the same person? Getting it wrong is not a
// cosmetic bug in either direction — splitting one person in two DOUBLES their
// numbers, merging two people HIDES one of them.
//
// We key on the DISPLAY NAME, not `fromDeviceId`, because a deviceId is
// per-install. Observed in a real inbox: one detective appeared under two
// device ids (reinstall / second machine) while an older push used a bare name
// and the newer ones a ranked one. Keyed by device he would have been counted
// three times; keyed by raw name, twice.
//
// So the name is normalised: case folded, rank/title prefix removed, and a
// trailing badge parenthetical dropped. Two genuinely different people would
// have to share a full name to collide, which is rare and immediately visible
// on screen — whereas silently doubled case counts look like real work.
// ---------------------------------------------------------------------------

const TITLE = /^(det|detective|sgt|sergeant|cpl|corporal|ofc|officer|lt|lieutenant|capt|captain|inv|investigator|dep|deputy|tpr|trooper|agent|chief|sheriff)\.?\s+/i;

/** Normalise an investigator display name into a stable identity key. */
export function normalizeSenderName(raw: unknown): string {
  let s = String(raw ?? "").trim().replace(/\s+/g, " ");
  s = s.replace(/\s*\([^)]*\)\s*$/, ""); // drop a trailing "(655)" badge
  while (TITLE.test(s)) s = s.replace(TITLE, "");
  return s.trim().toLowerCase();
}

/** Identity key for a delivery: normalised name, falling back to the device. */
function senderKey(d: any): string {
  return normalizeSenderName(d?.from) || String(d?.fromDeviceId || d?.id || "");
}

/**
 * Build a display-name canon for a set of digest rows.
 *
 * Investigator devices do not agree on how a person's name is spelled: the
 * same detective arrives as "Pat Example" from an older install and
 * "Det. Pat Example" from a newer one. Left alone that splits one human into
 * two workload rows, two calendar colours and two entries in the investigator
 * filter — which reads as two people carrying half a caseload each.
 *
 * Every spelling that normalises to the same identity is mapped onto a single
 * display form: the variant pushed most often, preferring the LONGER spelling
 * on a tie so the merged name keeps its rank rather than being flattened to a
 * bare first/last name.
 */
function canonicalNames(rows: any[]): Map<string, string> {
  const tally = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const raw = String(r?.assignee || "").trim();
    if (!raw) continue;
    const key = normalizeSenderName(raw);
    if (!key) continue;
    if (!tally.has(key)) tally.set(key, new Map());
    const m = tally.get(key)!;
    m.set(raw, (m.get(raw) || 0) + 1);
  }

  const canon = new Map<string, string>();
  for (const [key, variants] of tally) {
    let best = "";
    let bestScore = -1;
    for (const [name, n] of variants) {
      // Prefer a spelling that carries a rank ("Det. Example" over "Example") so a
      // merged roster reads uniformly, then the most frequently pushed form,
      // then the longer string. Without the rank preference the unit list ends
      // up half ranked and half bare purely by how often each device pushed.
      const score = (TITLE.test(name) ? 10_000 : 0) + n * 10 + Math.min(name.length, 9);
      if (score > bestScore) {
        best = name;
        bestScore = score;
      }
    }
    canon.set(key, best);
  }
  return canon;
}

/** Resolve one raw assignee string to its canonical display name. */
function canonName(
  canon: Map<string, string>,
  raw: unknown,
  fallback: string
): string {
  const s = String(raw || "").trim();
  if (!s) return fallback;
  return canon.get(normalizeSenderName(s)) || s;
}

/**
 * Reduce the inbox to the most-recent delivery of `dtype` PER SENDER.
 *
 * This is the function that makes the dashboard unit-wide. Reading only the
 * single newest delivery of a type (as the service layer used to) means the
 * last investigator to press Push silently replaces the whole unit's figures.
 */
function latestPerSender(deliveries: any[], dtype: string): any[] {
  const list = (Array.isArray(deliveries) ? deliveries : [])
    .filter((d) => d && d.dtype === dtype && d.body)
    .sort((a, b) => String(b.sentAt).localeCompare(String(a.sentAt)));

  const latest = new Map<string, any>();
  for (const d of list) {
    const key = senderKey(d);
    if (!latest.has(key)) latest.set(key, d);
  }
  return [...latest.values()];
}

/** Pull a numeric value out of a headline row whose value may be "12" or "$1,200" or "48%". */
function num(v: unknown): number {
  if (typeof v === "number") return v;
  const n = parseInt(String(v ?? "").replace(/[^0-9-]/g, ""), 10);
  return Number.isFinite(n) ? n : 0;
}

/** Look up a headline row by case-insensitive label substring. */
function headlineVal(
  headline: Array<{ label: string; value: unknown }>,
  match: RegExp
): { value: unknown } | undefined {
  return headline.find((h) => match.test(String(h.label || "")));
}

/**
 * Map a pushed stats snapshot body into the Dashboard's Stats shape.
 * Only the metric cards the snapshot actually carries are emitted (Open /
 * Closed); the rest of the dashboard's cards need data the snapshot doesn't
 * include. The donut breakdown is derived from byStatus.
 */
export function deriveStatsFromDelivery(body: any): Stats {
  return buildStats(statsRawFromBody(body));
}

/**
 * Unit-wide Stats: the newest snapshot from EVERY investigator, summed.
 *
 * This is what Reports and the Dashboard cards read. The single-delivery
 * version above is kept for callers that genuinely mean "this one push".
 */
export function deriveStatsFromDeliveries(deliveries: any[]): Stats {
  const acc = emptyStatsRaw();
  for (const d of latestPerSender(deliveries, "stats")) {
    const r = statsRawFromBody(d.body);
    acc.total += r.total;
    acc.open += r.open;
    acc.closed += r.closed;
    (Object.keys(acc.buckets) as CaseState[]).forEach((k) => {
      acc.buckets[k] += r.buckets[k];
    });
  }
  return buildStats(acc);
}

type StatsRaw = {
  total: number;
  open: number;
  closed: number;
  buckets: Record<CaseState, number>;
};

function emptyStatsRaw(): StatsRaw {
  return {
    total: 0,
    open: 0,
    closed: 0,
    buckets: { Open: 0, Ongoing: 0, Closed: 0, Transferred: 0 },
  };
}

/** Pull the raw countable numbers out of one pushed stats body. */
function statsRawFromBody(body: any): StatsRaw {
  const headline: Array<{ label: string; value: unknown }> = Array.isArray(
    body?.headline
  )
    ? body.headline
    : [];
  const byStatus: Array<{ label: string; count: number }> = Array.isArray(
    body?.byStatus
  )
    ? body.byStatus
    : [];

  const raw = emptyStatsRaw();
  raw.total = num(headlineVal(headline, /total/i)?.value);
  raw.open = num(headlineVal(headline, /^open|\bopen\b/i)?.value);
  raw.closed = num(headlineVal(headline, /clos/i)?.value);
  byStatus.forEach((r) => {
    raw.buckets[toCaseState(r.label)] += num(r.count);
  });
  return raw;
}

/** Shape summed counts into the Dashboard's Stats object. */
function buildStats(raw: StatsRaw): Stats {
  const metrics: Metric[] = [];
  const card = (
    key: MetricKey,
    label: string,
    value: string | number
  ): Metric => ({
    key,
    label,
    value: String(value),
    delta: "—",
    deltaDirection: "up",
    comparison: "live snapshot",
    scope: "MTD",
  });
  metrics.push(card("casesOpened", "Cases Open", raw.open));
  metrics.push(card("casesClosed", "Cases Closed", raw.closed));

  const buckets = raw.buckets;
  const bucketTotal =
    buckets.Open + buckets.Ongoing + buckets.Closed + buckets.Transferred;
  const totalCases = raw.total || bucketTotal;

  const breakdown: CaseBreakdownSlice[] = (
    Object.keys(buckets) as CaseState[]
  )
    .filter((state) => buckets[state] > 0)
    .map((state) => ({
      state,
      count: buckets[state],
      pct: bucketTotal ? Math.round((buckets[state] / bucketTotal) * 100) : 0,
    }));

  // Snapshot carries no time series, so the trend graph stays empty.
  return {
    metrics,
    trend: [],
    totalCases,
    breakdown,
  };
}

/**
 * Normalise the optional `tasks` array on a digest row (or the top-level
 * `unassignedTasks`). Defensive in the same way the notes mapper is: an older
 * investigator build, or a device with Task Sharing off, simply sends nothing
 * and we return undefined so the UI hides the section instead of rendering an
 * empty content panel.
 */
function normalizeTasks(raw: any): SharedTask[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = raw
    .map((t: any) => ({
      title: String(t?.title || ""),
      // Omit rather than carry an empty string, so `n.notes &&` checks in the
      // UI stay honest.
      notes: t?.notes ? String(t.notes) : undefined,
      due: String(t?.due || ""),
      allDay: t?.allDay !== false,
      priority: String(t?.priority || "medium").toLowerCase(),
      completed: Boolean(t?.completed),
      completedAt: String(t?.completedAt || ""),
      attachments: Number(t?.attachments) || 0,
    }))
    .filter((t: SharedTask) => t.title);
  return out.length ? out : undefined;
}

// ---------------------------------------------------------------------------
// Sexual assault kits (Kit Compliance).
//
// The investigator sends SakCore.supervisorKits() output: identifiers, status,
// dates, deadline states and notification COUNTS. Nothing victim-identifying
// is sent, and normalizeKits() copies only the fields below, so a payload that
// carried extra keys would still be reduced to this shape.
//
// Deadline states are what the investigator's device computed at push time.
// A deadline that has since passed is shown as overdue (liveDeadlineState), so
// a digest that is hours or days old still reads correctly on the day.
// ---------------------------------------------------------------------------

const KIT_STATES: KitDeadlineState[] = ["ok", "dueSoon", "overdue", "met", "closed"];
const KIT_DATE_FIELDS: KitDateField[] = [
  "collected",
  "agencyReceived",
  "evidenceSubmitted",
  "labSubmitted",
  "labReceived",
  "resultsReceived",
  "destructionEligible",
  "destroyed",
];
const KITS_PER_CASE = 50;
const DEADLINES_PER_KIT = 12;
const NOTIFICATIONS_PER_KIT = 50;
const KIT_LEAD_WINDOW_DAYS = 30;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A parseable timestamp, re-serialised as ISO; "" otherwise. */
function isoOrEmpty(v: unknown): string {
  const s = String(v ?? "").trim();
  if (!s) return "";
  const t = new Date(s).getTime();
  return Number.isNaN(t) ? "" : new Date(t).toISOString();
}

function capText(v: unknown, max: number): string {
  return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

/** Accepts only a real calendar date in YYYY-MM-DD form (2026-02-31 is rejected). */
function ymdOrEmpty(v: unknown): string {
  const s = String(v ?? "").trim();
  if (!YMD_RE.test(s)) return "";
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const real = dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  return real ? s : "";
}

/** Local calendar date as YYYY-MM-DD. */
export function localYmd(d: Date = new Date()): string {
  return (
    d.getFullYear() +
    "-" +
    String(d.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(d.getDate()).padStart(2, "0")
  );
}

/** Whole days from `a` to `b` (both YYYY-MM-DD). Positive when b is later. */
export function dayDiff(a: string, b: string): number {
  const n = (s: string) => {
    const [y, m, d] = s.split("-").map(Number);
    return Date.UTC(y, m - 1, d) / 86400000;
  };
  return Math.round(n(b) - n(a));
}

/** An open (not met, not closed, not information-only) deadline. */
export function isOpenDeadline(d: KitDeadline): boolean {
  return !d.info && (d.state === "ok" || d.state === "dueSoon" || d.state === "overdue");
}

/**
 * The state to SHOW for a deadline on `today`. An open deadline whose due date
 * has passed is overdue regardless of what the device said when it pushed.
 */
export function liveDeadlineState(d: KitDeadline, today: string): KitDeadlineState {
  if (isOpenDeadline(d) && d.due < today) return "overdue";
  return d.state;
}

/** Earliest open deadline, or null. */
export function nextOpenDeadline(kit: SakKit): KitDeadline | null {
  return (
    kit.deadlines
      .filter(isOpenDeadline)
      .sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0))[0] || null
  );
}

/**
 * Validate one pushed kit list. Returns undefined when the field is absent or
 * not a list, so the UI hides the section rather than rendering an empty one.
 * `investigator` is used when the kit row does not name its holder.
 */
export function normalizeKits(raw: unknown, investigator = ""): SakKit[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: SakKit[] = [];
  for (const item of raw.slice(0, KITS_PER_CASE)) {
    if (!item || typeof item !== "object") continue;
    const k = item as Record<string, any>;

    const dates: Partial<Record<KitDateField, string>> = {};
    for (const f of KIT_DATE_FIELDS) {
      const d = ymdOrEmpty(k.dates?.[f]);
      if (d) dates[f] = d;
    }

    const deadlines: KitDeadline[] = [];
    const rawDeadlines: unknown[] = Array.isArray(k.deadlines) ? k.deadlines : [];
    for (const dl of rawDeadlines.slice(0, DEADLINES_PER_KIT)) {
      if (!dl || typeof dl !== "object") continue;
      const x = dl as Record<string, any>;
      const due = ymdOrEmpty(x.due);
      const state = String(x.state ?? "") as KitDeadlineState;
      if (!due || !KIT_STATES.includes(state)) continue;
      deadlines.push({
        rule: capText(x.rule, 40),
        label: capText(x.label, 120),
        due,
        state,
        late: x.late === true,
        info: x.info === true,
      });
    }

    const lastRaw = k.lastNotified && typeof k.lastNotified === "object" ? k.lastNotified : null;
    const holder = capText(k.investigator, 120) || capText(investigator, 120);
    // Notifications: four labels each. Any other key (a note, a name) is dropped.
    const notifications: KitNotification[] = [];
    const rawNotes: unknown[] = Array.isArray(k.notifications) ? k.notifications : [];
    for (const n of rawNotes.slice(0, NOTIFICATIONS_PER_KIT)) {
      if (!n || typeof n !== "object") continue;
      const x = n as Record<string, any>;
      const entry: KitNotification = {
        date: ymdOrEmpty(x.date),
        kind: capText(x.kind, 60),
        method: capText(x.method, 40),
        outcome: capText(x.outcome, 40),
      };
      if (entry.date || entry.kind) notifications.push(entry);
    }
    notifications.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const kit: SakKit = {
      kitRef: capText(k.kitRef, 80) || "Sexual assault kit",
      cosakNumber: capText(k.cosakNumber, 80),
      propertyBarcode: capText(k.propertyBarcode, 80),
      lab: capText(k.lab, 120),
      status: capText(k.status, 80),
      location: capText(k.location, 80),
      reporting: capText(k.reporting, 80),
      dates,
      deadlines,
      lastNotified: lastRaw
        ? { date: ymdOrEmpty(lastRaw.date), method: capText(lastRaw.method, 40) }
        : null,
      notificationCount: Math.max(0, Math.min(9999, Number(k.notificationCount) || 0)),
      notifications,
      dateAdded: ymdOrEmpty(k.dateAdded),
      caseCreated: ymdOrEmpty(k.caseCreated),
      pushedAt: isoOrEmpty(k.pushedAt),
      investigator: holder,
      destroyed: !!dates.destroyed || capText(k.status, 80) === "Destroyed",
      awaitingResults: !!dates.labSubmitted && !dates.resultsReceived,
    };
    if (kit.destroyed) kit.awaitingResults = false;
    out.push(kit);
  }
  return out;
}

/**
 * Kit rows for one case as they arrive on the wire: each tagged with the
 * investigator who pushed them, so a second investigator's kits on the same
 * case are not lost when the duplicate case row is folded away.
 */
function tagKits(raw: unknown, assignee: unknown, pushedAt?: unknown): unknown[] {
  if (!Array.isArray(raw)) return [];
  // pushedAt is the delivery's own timestamp, never a value from the payload.
  return raw
    .filter((k) => k && typeof k === "object")
    .map((k: any) => ({
      ...k,
      investigator: k.investigator || String(assignee || ""),
      pushedAt: pushedAt ? String(pushedAt) : "",
    }));
}

/**
 * Identity of a kit within ONE case: its kit reference, case-insensitive.
 * Empty references are never treated as duplicates of each other.
 */
function kitKey(k: any): string {
  return capText(k?.kitRef, 80).toLowerCase();
}

/**
 * Union kit lists for one case, keeping the first copy of each kit. Callers
 * pass the freshest sender's kits first, so the newest push wins.
 */
function mergeKitLists(a: unknown[], b: unknown[]): unknown[] {
  const seen = new Set<string>();
  const out: unknown[] = [];
  for (const k of [...a, ...b]) {
    const key = kitKey(k);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    out.push(k);
  }
  return out.slice(0, KITS_PER_CASE);
}

export interface KitFlags {
  /** Any open deadline past its due date. */
  overdue: boolean;
  /** Any open deadline due within KIT_LEAD_WINDOW_DAYS (or flagged dueSoon). */
  dueSoon: boolean;
  /** Lab has the kit and results have not come back. */
  awaiting: boolean;
  destroyed: boolean;
}

/** The single source of truth for what a kit is "flagged" as on `now`. */
export function kitFlags(k: SakKit, now: Date = new Date()): KitFlags {
  const today = localYmd(now);
  let overdue = false;
  let dueSoon = false;
  for (const d of k.deadlines.filter(isOpenDeadline)) {
    const st = liveDeadlineState(d, today);
    if (st === "overdue") overdue = true;
    else if (st === "dueSoon" || (d.due >= today && dayDiff(today, d.due) <= KIT_LEAD_WINDOW_DAYS)) dueSoon = true;
  }
  return { overdue, dueSoon, awaiting: k.awaitingResults && !k.destroyed, destroyed: k.destroyed };
}

/** Kit Compliance figures for the dashboard tiles. Flags are independent, so a kit can count in two tiles. */
export function kitStats(kits: SakKit[], now: Date = new Date()) {
  const s = { kits: kits.length, open: 0, overdue: 0, dueSoon: 0, awaitingResults: 0, destroyed: 0 };
  for (const k of kits) {
    const f = kitFlags(k, now);
    if (f.destroyed) s.destroyed++;
    else s.open++;
    if (f.awaiting) s.awaitingResults++;
    if (f.overdue) s.overdue++;
    if (f.dueSoon) s.dueSoon++;
  }
  return s;
}


/** Badge tone for a case's kits: red if any is overdue, amber if any is due soon. */
export function caseKitTone(kits: SakKit[] | undefined, now: Date = new Date()): "overdue" | "dueSoon" | "ok" {
  const today = localYmd(now);
  let tone: "overdue" | "dueSoon" | "ok" = "ok";
  for (const k of kits || []) {
    for (const d of k.deadlines.filter(isOpenDeadline)) {
      const st = liveDeadlineState(d, today);
      if (st === "overdue") return "overdue";
      if (st === "dueSoon") tone = "dueSoon";
    }
  }
  return tone;
}

/** Flatten every case's kits into one list, carrying its case number and state. */
export function flattenKits(cases: CaseStatus[]): CaseKit[] {
  const out: CaseKit[] = [];
  for (const c of cases) {
    for (const k of c.kits || []) {
      out.push({ ...k, caseNumber: c.caseNumber, caseState: c.state });
    }
  }
  return out;
}

/**
 * Supervisor alerts for kit deadlines that are overdue, or due soon as the
 * investigator's device flagged them. Information-only deadlines never alert.
 * Ids are stable per (case, kit, rule, due) so a re-push does not duplicate.
 */
export function deriveKitAlerts(cases: CaseStatus[], now: Date = new Date()): Alert[] {
  const today = localYmd(now);
  const out: (Alert & { _due: string; _rank: number })[] = [];
  for (const c of cases) {
    for (const k of c.kits || []) {
      for (const d of k.deadlines) {
        if (!isOpenDeadline(d)) continue;
        const st = liveDeadlineState(d, today);
        if (st !== "overdue" && st !== "dueSoon") continue;
        const kitId = kitKey(k) || k.kitRef;
        const what = d.label || d.rule;
        const who = k.investigator || c.detective || "";
        // Overdue: whole days since the due date. Due soon: whole days until it.
        const late = dayDiff(d.due, today);
        const left = dayDiff(today, d.due);
        const timing =
          st === "overdue"
            ? `Due ${d.due}, ${late} day${late === 1 ? "" : "s"} late.`
            : left <= 0
            ? `Due ${d.due}, due today.`
            : `Due ${d.due}, in ${left} day${left === 1 ? "" : "s"}.`;
        const asOf = k.pushedAt ? ` · as of push ${localYmd(new Date(k.pushedAt))}` : "";
        out.push({
          id: `kit:${c.caseNumber}:${kitId}:${d.rule}:${d.due}`,
          severity: st === "overdue" ? "critical" : "warning",
          category: "Kit Compliance",
          title: `Kit ${st === "overdue" ? "overdue" : "due soon"}: ${what} — ${c.caseNumber} (${k.kitRef})`,
          detail: `${timing} ${who}`.trim() + asOf,
          time: `Due ${d.due}`,
          _due: d.due,
          _rank: st === "overdue" ? 0 : 1,
        });
      }
    }
  }
  out.sort((a, b) => a._rank - b._rank || (a._due < b._due ? -1 : a._due > b._due ? 1 : 0));
  return out.map(({ _due, _rank, ...alert }) => alert);
}

/** Deadlines that are victim notifications (not the lab submission). */
export const KIT_NOTIFY_RULES = ["notify90", "resultsNotify", "destruction60"];

/** Earliest open victim-notification deadline, or null. */
export function nextNotificationDeadline(kit: SakKit): KitDeadline | null {
  return (
    kit.deadlines
      .filter((d) => isOpenDeadline(d) && KIT_NOTIFY_RULES.includes(d.rule))
      .sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0))[0] || null
  );
}

/** One row of the dashboard's Sexual Assault Kits card. */
export interface KitTrackerRow {
  key: string;
  caseNumber: string;
  detective: string;
  caseCreated: string;
  kitRef: string;
  /** Next open victim notification (null when none is open). */
  nextNotify: KitDeadline | null;
  nextNotifyState: KitDeadlineState | null;
  flags: KitFlags;
  kit: CaseKit;
}

/**
 * Rows for the Sexual Assault Kits card: overdue first, then due soon, then
 * the rest by next notification date; destroyed kits last.
 */
export function buildKitTracker(kits: CaseKit[], now: Date = new Date()): KitTrackerRow[] {
  const today = localYmd(now);
  const rows = kits.map((k, i) => {
    const flags = kitFlags(k, now);
    const nextNotify = nextNotificationDeadline(k);
    const group = flags.destroyed ? 3 : flags.overdue ? 0 : flags.dueSoon ? 1 : 2;
    return {
      key: `${k.caseNumber}::${k.kitRef}::${i}`,
      caseNumber: k.caseNumber,
      detective: k.investigator || "—",
      caseCreated: k.caseCreated,
      kitRef: k.kitRef,
      nextNotify,
      nextNotifyState: nextNotify ? liveDeadlineState(nextNotify, today) : null,
      flags,
      kit: k,
      _group: group,
      _due: nextNotify ? nextNotify.due : "9999-12-31",
    };
  });
  rows.sort(
    (a, b) =>
      a._group - b._group ||
      (a._due < b._due ? -1 : a._due > b._due ? 1 : 0) ||
      a.caseNumber.localeCompare(b.caseNumber)
  );
  return rows.map(({ _group, _due, ...r }) => r);
}

// ---------------------------------------------------------------------------
// Investigator check-ins — when each investigator last pushed.
//
// Pushes are manual, so everything on this dashboard is only as fresh as the
// investigator's last push. One row per investigator (same name identity as
// the rest of the dashboard), from the deliveries already in the inbox.
// ---------------------------------------------------------------------------

export interface CheckinThresholds {
  amber: number;
  red: number;
}
export const CHECKIN_DEFAULTS: CheckinThresholds = { amber: 7, red: 14 };

export function deriveCheckins(deliveries: any[]): InvestigatorCheckin[] {
  const list = (Array.isArray(deliveries) ? deliveries : []).filter(
    (d) => d && (d.dtype === "stats" || d.dtype === "caseStatus") && isoOrEmpty(d.sentAt)
  );
  const canon = canonicalNames(list.map((d) => ({ assignee: d.from })));
  const by = new Map<string, { name: string; stats: string; digest: any }>();
  for (const d of list) {
    const key = senderKey(d);
    if (!key) continue;
    const cur = by.get(key) || { name: canonName(canon, d.from, "Investigator"), stats: "", digest: null };
    const at = isoOrEmpty(d.sentAt);
    if (d.dtype === "stats") {
      if (at > cur.stats) cur.stats = at;
    } else if (!cur.digest || at > isoOrEmpty(cur.digest.sentAt)) {
      cur.digest = d;
    }
    by.set(key, cur);
  }
  const out: InvestigatorCheckin[] = [];
  for (const v of by.values()) {
    const digestAt = v.digest ? isoOrEmpty(v.digest.sentAt) : "";
    const times = [v.stats, digestAt].filter(Boolean).sort();
    const rows: any[] = Array.isArray(v.digest?.body?.rows) ? v.digest.body.rows : [];
    const m = v.digest?.manifest || {};
    const kitsShared = m.kitsShared === true;
    const counted = rows.reduce((n, r) => n + (Array.isArray(r?.kits) ? r.kits.length : 0), 0);
    out.push({
      name: v.name,
      lastStats: v.stats,
      lastCaseStatus: digestAt,
      oldest: times[0] || "",
      newest: times[times.length - 1] || "",
      kitsShared,
      kitCount: kitsShared ? Math.max(0, Number(m.kitCount) || counted) : 0,
      caseCount: rows.length,
    });
  }
  // Stalest first: the investigator the supervisor needs to chase leads.
  out.sort((a, b) => (a.oldest < b.oldest ? -1 : a.oldest > b.oldest ? 1 : a.name.localeCompare(b.name)));
  return out;
}

/** Whole days since an ISO timestamp (0 when in the future or missing). */
export function daysSince(iso: string, now: Date = new Date()): number {
  const t = iso ? new Date(iso).getTime() : NaN;
  if (Number.isNaN(t)) return 0;
  return Math.max(0, Math.floor((now.getTime() - t) / 86400000));
}

/** Tone for one check-in, from the older of its two pushes. */
export function checkinTone(
  c: InvestigatorCheckin,
  thresholds: CheckinThresholds = CHECKIN_DEFAULTS,
  now: Date = new Date()
): "ok" | "amber" | "red" {
  if (!c.oldest) return "red";
  const age = daysSince(c.oldest, now);
  if (age >= thresholds.red) return "red";
  if (age >= thresholds.amber) return "amber";
  return "ok";
}

/** Map a pushed case-status digest body into CaseStatus rows. */
export function deriveCasesFromDigest(body: any): CaseStatus[] {
  const rows: any[] = Array.isArray(body?.rows) ? body.rows : [];
  // Kit holders are names too, so they join the same spelling canon.
  const kitHolders = rows.flatMap((r) =>
    (Array.isArray(r?.kits) ? r.kits : []).map((k: any) => ({ assignee: k?.investigator }))
  );
  const canon = canonicalNames([...rows, ...kitHolders]);
  return rows.map((r) => {
    const activity = r.activity && typeof r.activity === "object" ? r.activity : undefined;
    const latest = activity?.events?.[0];
    const lastActivityDate = String(
      activity?.lastActivity || r.lastActivity || ""
    ).slice(0, 10);
    const isArrest = /arrest/i.test(String(r.state || ""));
    // `notes` is absent unless the investigator opted into notes sharing.
    // Normalize defensively: an older investigator build, or a row that
    // predates the opt-in, simply yields undefined and the UI hides the
    // section rather than rendering an empty content panel.
    const notes: CaseNote[] | undefined = Array.isArray(r.notes)
      ? r.notes
          .map((n: any) => ({
            date: String(n?.date || ""),
            text: String(n?.text || ""),
            truncated: Boolean(n?.truncated),
            edited: Boolean(n?.edited),
            attachments: Number(n?.attachments) || 0,
          }))
          .filter((n: CaseNote) => n.text)
      : undefined;
    const tasks = normalizeTasks(r.tasks);
    const kits = normalizeKits(r.kits, String(r.assignee || ""))?.map((k) => ({
      ...k,
      investigator: canonName(canon, k.investigator, "—"),
    }));
    return {
      caseNumber: String(r.caseNumber || "—"),
      detective: canonName(canon, r.assignee, "—"),
      state: toCaseState(r.state),
      caseType: String(r.risk || "—"),
      description: String(r.label || ""),
      openedDate: lastActivityDate,
      ageDays: 0,
      lastActivity: latest ? String(latest.action) : String(r.state || "Updated"),
      lastActivityKind: isArrest ? "Arrest" : "New Case",
      lastActivityDate,
      activity,
      ...(notes && notes.length ? { notes } : {}),
      ...(tasks ? { tasks } : {}),
      ...(kits && kits.length ? { kits } : {}),
    };
  });
}

/**
 * Merge the newest case digest from EVERY investigator into one row list.
 *
 * Rows are de-duplicated by case number because two investigators can legit-
 * imately carry the same case (co-case, assist, or a reassignment that both
 * devices still remember). `latestPerSender` hands back senders in globally
 * newest-first order, so the first copy we see is the freshest one and later
 * duplicates are dropped.
 */
function mergedDigestRows(deliveries: any[]): any[] {
  const byCase = new Map<string, any>();
  const loose: any[] = [];
  for (const d of latestPerSender(deliveries, "caseStatus")) {
    const rows: any[] = Array.isArray(d.body?.rows) ? d.body.rows : [];
    for (const r of rows) {
      const cn = String(r?.caseNumber || "").trim().toLowerCase();
      if (!cn) {
        loose.push(r);
        continue;
      }
      const kits = tagKits(r.kits, r.assignee, d.sentAt);
      const kept = byCase.get(cn);
      if (!kept) {
        byCase.set(cn, { ...r, kits: mergeKitLists([], kits) });
        continue;
      }
      // Same case from a second investigator: the row stays with the freshest
      // sender, but kits they hold that the first copy lacks are unioned on.
      if (kits.length) {
        kept.kits = mergeKitLists(Array.isArray(kept.kits) ? kept.kits : [], kits);
      }
    }
  }
  return [...byCase.values(), ...loose];
}

/** Unit-wide case list: every investigator's newest digest, de-duplicated. */
export function deriveCasesFromDigests(deliveries: any[]): CaseStatus[] {
  return deriveCasesFromDigest({ rows: mergedDigestRows(deliveries) });
}

/** Unit-wide workload table: every investigator's newest digest, merged. */
export function deriveWorkloadFromDigests(
  deliveries: any[]
): InvestigatorWorkload[] {
  return deriveWorkloadFromDigest({ rows: mergedDigestRows(deliveries) });
}

/**
 * Map a pushed opsPlan delivery into the Dashboard's OpsPlan shape.
 *
 * The investigator sends a manifest ({ title, caseNumber, risk, date,
 * location }) plus a one-page PDF body. The supervisor's review status lives
 * on the delivery itself: status "approved" → Signed, "returned" → Returned,
 * everything else → Pending. The signature / return decision (if any) is
 * carried in delivery.decision.
 */
export function deriveOpsPlanFromDelivery(delivery: any): OpsPlan {
  const m = delivery?.manifest || {};
  const status: OpsPlan["status"] =
    delivery?.status === "approved"
      ? "Signed"
      : delivery?.status === "returned"
      ? "Returned"
      : "Pending";

  const summaryBits = [
    m.caseNumber ? `Case ${m.caseNumber}` : null,
    m.date || null,
    m.location || null,
  ].filter(Boolean);

  const plan: OpsPlan = {
    id: String(delivery?.id || m.caseNumber || "OPS"),
    title: String(m.title || "Operations Plan"),
    detective: String(delivery?.from || "Investigator"),
    submittedDate: String(delivery?.sentAt || new Date().toISOString()),
    risk: toRiskLevel(m.risk),
    status,
    summary: summaryBits.join(" · ") || "One-page OPS plan submitted for approval.",
  };

  const dec = delivery?.decision;
  if (dec) {
    plan.signedBy = dec.by;
    plan.signedAt = dec.at;
    plan.comments = dec.comments;
  }
  // Carry the attached one-page PDF through so the review modal can open it.
  if (delivery?.body?.pdfBase64) {
    plan.fileName = delivery.body.fileName || "operations-plan.pdf";
    plan.pdfBase64 = delivery.body.pdfBase64;
  }
  return plan;
}

/**
 * Map a pushed caseReview delivery into the Case Review screen's shape.
 *
 * The investigator packages Case Overview + Reports + Case Notes into one
 * PDF and sends a manifest ({ title, caseNumber, sections, note }) plus the
 * document body. The supervisor's decision lives on the delivery itself:
 * status "approved" → Approved, "returned" → Returned, everything else →
 * Pending. Same defensive style as deriveOpsPlanFromDelivery — this arrived
 * off a socket, so every field may be missing.
 */
export function deriveCaseReviewFromDelivery(delivery: any): CaseReview {
  const m = delivery?.manifest || {};
  const status: CaseReview["status"] =
    delivery?.status === "approved"
      ? "Approved"
      : delivery?.status === "returned"
      ? "Returned"
      : "Pending";

  const review: CaseReview = {
    id: String(delivery?.id || m.caseNumber || "CR"),
    caseNumber: String(m.caseNumber || "—"),
    title: String(m.title || `Case Review — ${m.caseNumber || "unnumbered case"}`),
    detective: String(delivery?.from || "Investigator"),
    badge: String(delivery?.fromBadge || ""),
    // A malformed sections list degrades to "none listed" rather than crashing.
    sections: Array.isArray(m.sections)
      ? m.sections.map((s: unknown) => String(s || "").trim()).filter(Boolean)
      : [],
    note: String(m.note || ""),
    submittedDate: String(delivery?.sentAt || new Date().toISOString()),
    status,
  };

  const dec = delivery?.decision;
  if (dec) {
    review.decidedBy = dec.by;
    review.decidedAt = dec.at;
    review.comments = dec.comments;
  }
  // Carry the packaged PDF through so the review modal can open it.
  if (delivery?.body?.pdfBase64) {
    review.fileName = delivery.body.fileName || "case-review.pdf";
    review.pdfBase64 = delivery.body.pdfBase64;
  }
  return review;
}

/**
 * Aggregate a pushed case-status digest into per-investigator workload rows.
 * Cases are grouped by assignee; open/ongoing/aging counts are derived from
 * each row's state and last-activity date. The snapshot carries no creation
 * dates, so "new this month" is reported as 0.
 */
export function deriveWorkloadFromDigest(body: any): InvestigatorWorkload[] {
  const rows: any[] = Array.isArray(body?.rows) ? body.rows : [];
  type Agg = { total: number; open: number; ongoing: number; aging: number };
  const byInv = new Map<string, Agg>();
  const canon = canonicalNames(rows);

  rows.forEach((r) => {
    const name = canonName(canon, r.assignee, "Investigator");
    const g = byInv.get(name) || { total: 0, open: 0, ongoing: 0, aging: 0 };
    const state = toCaseState(r.state);
    g.total += 1;
    if (state !== "Closed" && state !== "Transferred") g.open += 1;
    if (state === "Ongoing") g.ongoing += 1;
    const t = Date.parse(String(r.lastActivity || ""));
    if (!Number.isNaN(t) && (Date.now() - t) / 86_400_000 > 60) g.aging += 1;
    byInv.set(name, g);
  });

  return [...byInv.entries()]
    .map(([name, g]) => ({
      id: "inv-" + name.replace(/\s+/g, "-").toLowerCase(),
      name,
      initials: initials(name),
      total: g.total,
      open: g.open,
      ongoing: g.ongoing,
      aging: g.aging,
      newMtd: 0,
      band: (g.total >= 12 ? "High" : g.total >= 5 ? "Balanced" : "Light") as
        | "High"
        | "Balanced"
        | "Light",
    }))
    .sort((a, b) => b.total - a.total);
}

/**
 * Synthesize the Unit Overview trend (Cases Opened / Closed / Arrests) from
 * the per-case data the digest now carries. The pushed *stats* snapshot has no
 * time series, but the *case-status* digest does (real createdAt via the
 * "Case opened" activity event, plus closed/transferred + arrest dates).
 *
 * The `range` controls the window + bucket granularity:
 *   - "month"   → weekly buckets within the current calendar month
 *   - "quarter" → weekly buckets across the last ~13 weeks
 *   - "year"    → monthly buckets across the last 12 months
 */
export type TrendRange = "month" | "quarter" | "year";

function _startOfWeek(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - x.getDay()); // Sunday start
  return x;
}

export function deriveTrendFromCases(
  cases: CaseStatus[],
  range: TrendRange = "month"
): TrendPoint[] {
  const now = new Date();
  let windowStart: Date;
  let granularity: "week" | "month";
  if (range === "year") {
    windowStart = new Date(now.getFullYear(), now.getMonth() - 11, 1);
    granularity = "month";
  } else if (range === "quarter") {
    windowStart = new Date(now);
    windowStart.setDate(now.getDate() - 91);
    granularity = "week";
  } else {
    windowStart = new Date(now.getFullYear(), now.getMonth(), 1);
    granularity = "week";
  }

  // Collect (date, series) contributions from each case.
  const pts: { date: string; series: "casesOpened" | "casesClosed" | "arrests" }[] = [];
  cases.forEach((c) => {
    const openedEv = c.activity?.events?.find((e) => /case opened/i.test(e.action));
    pts.push({ date: openedEv?.date || c.openedDate, series: "casesOpened" });
    if (c.state === "Closed" || c.state === "Transferred")
      pts.push({ date: c.lastActivityDate, series: "casesClosed" });
    if (c.lastActivityKind === "Arrest")
      pts.push({ date: c.lastActivityDate, series: "arrests" });
  });

  type Bucket = {
    label: string;
    sortKey: string;
    casesOpened: number;
    casesClosed: number;
    arrests: number;
  };
  const buckets = new Map<string, Bucket>();
  pts.forEach(({ date, series }) => {
    const d = new Date(date);
    if (isNaN(+d) || d < windowStart) return;
    let key: string;
    let label: string;
    if (granularity === "month") {
      key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      label = new Date(d.getFullYear(), d.getMonth(), 1).toLocaleDateString(undefined, {
        month: "short",
      });
    } else {
      const ws = _startOfWeek(d);
      key = ws.toISOString().slice(0, 10);
      label = ws.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    }
    let b = buckets.get(key);
    if (!b) {
      b = { label, sortKey: key, casesOpened: 0, casesClosed: 0, arrests: 0 };
      buckets.set(key, b);
    }
    b[series]++;
  });

  return [...buckets.values()]
    .sort((a, b) => a.sortKey.localeCompare(b.sortKey))
    .map(({ label, casesOpened, casesClosed, arrests }) => ({
      label,
      casesOpened,
      casesClosed,
      arrests,
    }));
}

// ---------------------------------------------------------------------------
// Unit-wide metric values (for the configurable stat cards + Quick Stats).
//
// Each investigator's stats push carries (a) the small `headline`/`byStatus`
// summary it always sent, and (b) — once the investigator app is updated — a
// full `metrics` map { catalogKey -> number } mirroring their own dashboard.
// The supervisor sums the LATEST snapshot per investigator into unit totals so
// the cards reflect the whole unit, not one device. Metrics that predate the
// push extension are backfilled from the headline/byStatus so the cards still
// show real Open/Closed/New/Transferred/Inactive numbers today.
// ---------------------------------------------------------------------------

/** Pull a { key -> number } map out of ONE stats delivery body. */
export function extractMetricMap(body: any): Record<string, number> {
  const out: Record<string, number> = {};

  // (a) Full metrics map from an updated investigator push.
  const m = body?.metrics;
  if (m && typeof m === "object" && !Array.isArray(m)) {
    for (const [k, v] of Object.entries(m)) {
      const n = num(v);
      if (Number.isFinite(n)) out[k] = (out[k] || 0) + n;
    }
  }

  // (b) Backfill core case-flow metrics from the legacy headline/byStatus so
  //     the cards aren't blank on un-updated investigators.
  const headline: Array<{ label: string; value: unknown }> = Array.isArray(body?.headline)
    ? body.headline
    : [];
  const byStatus: Array<{ label: string; count: number }> = Array.isArray(body?.byStatus)
    ? body.byStatus
    : [];
  const hv = (re: RegExp): number | undefined => {
    const row = headlineVal(headline, re);
    return row ? num(row.value) : undefined;
  };
  const setIfAbsent = (key: string, val: number | undefined) => {
    if (val == null || !Number.isFinite(val)) return;
    if (out[key] == null) out[key] = val;
  };
  setIfAbsent("open_cases", hv(/^open|\bopen\b/i));
  setIfAbsent("cases_closed", hv(/clos/i));
  setIfAbsent("new_cases_assigned", hv(/new/i));

  // byStatus buckets → transferred / inactive
  let transferred = 0;
  let inactive = 0;
  byStatus.forEach((r) => {
    const s = String(r.label || "").toLowerCase();
    if (/transfer/.test(s)) transferred += num(r.count);
    if (/inactiv|hold|paus/.test(s)) inactive += num(r.count);
  });
  if (transferred) setIfAbsent("transferred_cases", transferred);
  if (inactive) setIfAbsent("inactive_cases", inactive);

  return out;
}

/**
 * Aggregate unit-wide metric values across every investigator's LATEST stats
 * delivery. `deliveries` is the raw inbox list; only dtype "stats" is used.
 */
export function aggregateMetricValues(deliveries: any[]): Record<string, number> {
  const total: Record<string, number> = {};
  for (const d of latestStatsPerSender(deliveries)) {
    const map = extractMetricMap(d.body);
    for (const [k, v] of Object.entries(map)) {
      total[k] = (total[k] || 0) + v;
    }
  }
  return total;
}

// ---------------------------------------------------------------------------
// Period-bucketed metric values.
//
// An updated investigator push carries `metricsByPeriod`:
//   { buckets: { allTime, month, quarter, year }, periods: { month:{label,…} } }
// Every bucket is summed independently across the unit, exactly like the
// all-time totals. Investigators still running a pre-period VIPER build send
// only the flat `metrics` map — their numbers land in all-time and they are
// reported in `staleSenders` so the UI can say *why* a period figure looks
// low rather than silently under-reporting.
// ---------------------------------------------------------------------------

/** Reduce the inbox to the most-recent stats delivery per sender. */
function latestStatsPerSender(deliveries: any[]): any[] {
  return latestPerSender(deliveries, "stats");
}

/** Coerce one wire bucket into a clean { key -> number } map. */
function cleanBucket(raw: any): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    const n = num(v);
    if (Number.isFinite(n)) out[k] = n;
  }
  return out;
}

export function aggregateMetricPeriods(deliveries: any[]): PeriodMetrics {
  const result = emptyPeriodMetrics();
  const senders = latestStatsPerSender(deliveries);
  const stale: string[] = [];
  let sawPeriods = false;

  for (const d of senders) {
    const bp = d.body?.metricsByPeriod;
    const buckets = bp?.buckets;

    // All-time always comes from the existing extractor so the legacy
    // headline/byStatus backfill keeps working for old senders.
    const allTime = extractMetricMap(d.body);
    for (const [k, v] of Object.entries(allTime)) {
      result.buckets.allTime[k] = (result.buckets.allTime[k] || 0) + v;
    }

    if (buckets && typeof buckets === "object") {
      sawPeriods = true;
      (["month", "quarter", "year"] as const).forEach((p) => {
        const b = cleanBucket(buckets[p]);
        for (const [k, v] of Object.entries(b)) {
          result.buckets[p][k] = (result.buckets[p][k] || 0) + v;
        }
      });
      // First sender with labels sets the wording for the whole unit; all
      // investigators compute the same calendar windows so they agree.
      const labels = bp?.periods;
      if (labels) {
        if (labels.month?.label) result.labels.month = String(labels.month.label);
        if (labels.quarter?.label) result.labels.quarter = String(labels.quarter.label);
        if (labels.year?.label) result.labels.year = String(labels.year.label);
      }
    } else {
      const who = String(d.from || d.fromDeviceId || "investigator");
      if (!stale.includes(who)) stale.push(who);
    }
  }

  result.hasPeriodData = sawPeriods;
  result.staleSenders = stale;
  return result;
}

// ---------------------------------------------------------------------------
// Upcoming tasks (unit-wide)
//
// Task Sharing is opt-in per investigator, so at any moment some devices send
// tasks and some do not. This aggregator takes the newest case-status digest
// PER SENDER — never just the single newest overall, which would show one
// investigator's calendar and silently hide everyone else's — and flattens
// both the per-case tasks and the standalone ones into a single sorted list.
// ---------------------------------------------------------------------------

/** Reduce the inbox to the most-recent caseStatus delivery per sender. */
function latestDigestPerSender(deliveries: any[]): any[] {
  return latestPerSender(deliveries, "caseStatus");
}

/**
 * Flatten every shared task across the unit into one list for the dashboard
 * panel.
 *
 * Ordering is deliberately not just "soonest first": an open task that is
 * already overdue outranks one due tomorrow, and completed items sink to the
 * bottom regardless of date. Undated tasks sort after dated ones — they are
 * real work, but they answer "what is outstanding", not "what is coming up".
 */
export function aggregateUpcomingTasks(deliveries: any[]): UpcomingTask[] {
  const out: UpcomingTask[] = [];
  const senders = latestDigestPerSender(deliveries);

  // One canon across the WHOLE unit, not per digest, so the same detective
  // gets one colour and one filter entry no matter which device described him.
  const canon = canonicalNames(
    senders.flatMap((d) => (Array.isArray(d.body?.rows) ? d.body.rows : []))
  );

  for (const d of senders) {
    // The sender's display name is the best attribution available; per-case
    // rows can override it with their own assignee.
    const sender = canonName(canon, d.from, String(d.fromDeviceId || "Investigator"));
    const rows: any[] = Array.isArray(d.body?.rows) ? d.body.rows : [];

    rows.forEach((r, ri) => {
      const tasks = normalizeTasks(r?.tasks);
      if (!tasks) return;
      const caseNumber = String(r.caseNumber || "") || null;
      const who = canonName(canon, r.assignee, sender);
      tasks.forEach((t, ti) => {
        out.push({ ...t, id: `${d.id || sender}:${ri}:${ti}`, detective: who, caseNumber });
      });
    });

    const loose = normalizeTasks(d.body?.unassignedTasks);
    if (loose) {
      loose.forEach((t, ti) => {
        out.push({ ...t, id: `${d.id || sender}:u:${ti}`, detective: sender, caseNumber: null });
      });
    }
  }

  const now = Date.now();
  const rank = (t: UpcomingTask) => {
    if (t.completed) return 3;
    if (!t.due) return 2;
    return Date.parse(t.due) < now ? 0 : 1; // overdue first, then upcoming
  };

  return out.sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra - rb;
    // Within "completed", newest-closed first; everywhere else, soonest first.
    if (ra === 3) return String(b.completedAt).localeCompare(String(a.completedAt));
    if (ra === 2) return a.title.localeCompare(b.title);
    return String(a.due).localeCompare(String(b.due));
  });
}
