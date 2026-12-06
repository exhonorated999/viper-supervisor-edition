// ---------------------------------------------------------------------------
// V.I.P.E.R. Supervisor Edition — shared data contracts
//
// These types ARE the integration seam. Today they are populated by the mock
// service (src/data/service.ts). Later, the same shapes will be the payloads
// exchanged over the LAN handshake with investigator V.I.P.E.R. devices:
//   - Stats        -> unit-level metrics (top row + YTD + trend series)
//   - CaseStatus[] -> read-only case records mirrored from investigators
//   - OpsPlan[]    -> OPS plans for supervisor review / digital sign-off
// Nothing in the UI should depend on the data SOURCE — only on these shapes.
// ---------------------------------------------------------------------------

export type RiskLevel = "High Risk" | "Medium Risk" | "Low Risk";

export type WorkloadBand = "High" | "Balanced" | "Light";

export type CaseState = "Open" | "Ongoing" | "Closed" | "Transferred";

export type MetricKey =
  | "casesOpened"
  | "casesClosed"
  | "arrests"
  | "warrantsAuthored"
  | "moneyRecovered"
  | "gunsRecovered"
  | "transfers";

/** Top-row metric card descriptor. */
export interface Metric {
  key: MetricKey;
  label: string;
  /** Pre-formatted display value, e.g. "48" or "$128,450". */
  value: string;
  /** Signed delta vs comparison period, e.g. "12%". */
  delta: string;
  deltaDirection: "up" | "down";
  /** "vs last month" | "vs last year" */
  comparison: string;
  scope: "MTD" | "YTD";
}

/** One point in the unit activity trend graph. */
export interface TrendPoint {
  label: string; // e.g. "Apr 1"
  casesOpened: number;
  casesClosed: number;
  arrests: number;
}

/** Case status breakdown slice (donut). */
export interface CaseBreakdownSlice {
  state: CaseState;
  count: number;
  pct: number;
}

/** Unit-level statistics payload. */
export interface Stats {
  metrics: Metric[];
  trend: TrendPoint[];
  totalCases: number;
  breakdown: CaseBreakdownSlice[];
}

/** A single redacted, metadata-only case activity event (no PII / content). */
export interface CaseActivityEvent {
  date: string; // ISO datetime
  lane: "incident" | "investigation" | "forensics" | "subject";
  category: string; // warrant | rms | digital | surveillance | fieldwork | custom …
  action: string; // curated status label, e.g. "Search warrant served"
  significance: "major" | "supporting";
}

/** Compact, PII-free activity rollup for one case. */
export interface CaseActivity {
  lastActivity: string; // ISO date
  totals: {
    total: number;
    warrants: number;
    warrantsServed: number;
    evidence: number;
    reports: number;
    fieldwork: number;
  };
  cadence: { week: string; count: number }[];
  events: CaseActivityEvent[];
}

/**
 * One investigator-written case note, received ONLY when the investigator has
 * opted into Settings → Supervisor Link → Case Notes Sharing on their device.
 *
 * This is the only shape in the mirror that carries case CONTENT rather than
 * metadata, so it is kept as its own type and rendered in its own visually
 * quarantined section — never merged into the metadata activity feed.
 * Attachment bytes/filenames and assigned-person names are stripped at the
 * source and never arrive here.
 */
export interface CaseNote {
  date: string; // ISO datetime
  text: string; // plain text, markup stripped at the source
  truncated: boolean; // source text exceeded the per-note cap
  edited: boolean;
  attachments: number; // COUNT ONLY — no files, no filenames
}

/**
 * One investigator task, received ONLY when the investigator has opted into
 * Settings → Supervisor Link → Task Sharing. A separate switch from notes, so
 * this can be present while `notes` is absent and vice versa.
 *
 * Like CaseNote this carries the investigator's own words (title / notes), so
 * it is rendered in its own quarantined section rather than merged into the
 * redacted metadata feed. Attached file NAMES are stripped at the source —
 * only the count survives.
 */
export interface SharedTask {
  title: string;
  notes?: string;
  due: string; // ISO datetime, or "" for an undated task
  allDay: boolean; // no wall-clock time was entered
  priority: string; // high | medium | low
  completed: boolean;
  completedAt: string; // ISO datetime, or ""
  attachments: number; // COUNT ONLY
}

/**
 * A SharedTask lifted out of its case (or out of no case at all) and tagged
 * with who it belongs to, for the unit-wide Upcoming Tasks panel.
 *
 * `caseNumber` is null for standalone reminders — a dashboard-level
 * "Court — Thursday" has no case, and that is exactly the kind of entry a
 * supervisor most wants to see.
 */
export interface UpcomingTask extends SharedTask {
  id: string;
  detective: string;
  caseNumber: string | null;
}

/** Deadline state as the investigator's device computed it at push time. */
export type KitDeadlineState = "ok" | "dueSoon" | "overdue" | "met" | "closed";

/** Date fields a kit can carry (YYYY-MM-DD). */
export type KitDateField =
  | "collected"
  | "agencyReceived"
  | "evidenceSubmitted"
  | "labSubmitted"
  | "labReceived"
  | "resultsReceived"
  | "destructionEligible"
  | "destroyed";

/** One statutory obligation on a kit (submit, victim update, results …). */
export interface KitDeadline {
  rule: string; // submit21 | notify90 | resultsNotify | lab180 | destruction60
  label: string;
  due: string; // YYYY-MM-DD
  state: KitDeadlineState;
  late: boolean; // met after the due date
  info: boolean; // information only (lab's own 180 days) — never alerted
}

/**
 * One sexual assault kit, from an investigator's Supervisor Link digest.
 *
 * Victim name, phone, email, facility, kit notes and notification notes are
 * NEVER sent and are not represented here. normalizeKits() copies only the
 * known fields below, so anything else in a payload is dropped on arrival.
 */
export interface SakKit {
  kitRef: string; // "CoSAK 24-0001" or a fallback label
  cosakNumber: string;
  propertyBarcode: string;
  lab: string;
  status: string; // human label, e.g. "Submitted to Laboratory"
  location: string; // human label, e.g. "At Lab"
  reporting: string; // human label, e.g. "Law enforcement report"
  dates: Partial<Record<KitDateField, string>>;
  deadlines: KitDeadline[];
  lastNotified: { date: string; method: string } | null;
  notificationCount: number;
  /** Notifications made, newest first. Labels only — never notes or who was reached. */
  notifications: KitNotification[];
  /** Day the kit was added in VIPER (YYYY-MM-DD) — "" from older builds. */
  dateAdded: string;
  /** Day the case was created in VIPER (YYYY-MM-DD) — "" from older builds. */
  caseCreated: string;
  /** When the digest carrying this kit was pushed (ISO) — "" if unknown. */
  pushedAt: string;
  /** Investigator who holds the kit (canonical display name). */
  investigator: string;
  destroyed: boolean;
  awaitingResults: boolean;
}

/** One victim notification as logged in VIPER (labels only). */
export interface KitNotification {
  date: string; // YYYY-MM-DD
  kind: string; // e.g. "Status update (90-day)"
  method: string; // e.g. "Phone call"
  outcome: string; // e.g. "Reached victim"
}

/** When one investigator last pushed to this supervisor. */
export interface InvestigatorCheckin {
  name: string;
  /** Last Stats Snapshot push (ISO) — "" if never. */
  lastStats: string;
  /** Last Case-Status Digest push (ISO) — "" if never. */
  lastCaseStatus: string;
  /** Older of the two pushes the investigator has ever sent (ISO). */
  oldest: string;
  /** Newer of the two (ISO). */
  newest: string;
  /** From the latest digest: kit sharing on, and how many kits. */
  kitsShared: boolean;
  kitCount: number;
  caseCount: number;
}

/** A kit lifted out of its case for the unit-wide Kit Compliance page. */
export interface CaseKit extends SakKit {
  caseNumber: string;
  caseState: CaseState;
}

/** Read-only case record mirrored from an investigator device. */
export interface CaseStatus {
  caseNumber: string;
  detective: string;
  state: CaseState;
  caseType: string;
  description: string;
  openedDate: string; // ISO date
  ageDays: number;
  lastActivity: string; // human label, e.g. "Arrest Made"
  lastActivityKind: "Arrest" | "Warrant" | "Evidence" | "Closed" | "New Case";
  lastActivityDate: string; // ISO date
  /** Redacted activity feed pushed from the investigator (optional). */
  activity?: CaseActivity;
  /** Case note text — present only when the investigator opted in. */
  notes?: CaseNote[];
  /** Task list — present only when the investigator opted in (separate switch). */
  tasks?: SharedTask[];
  /** Sexual assault kits — present only when the investigator opted in. */
  kits?: SakKit[];
}

/** Aggregated workload row for one investigator. */
export interface InvestigatorWorkload {
  id: string;
  name: string;
  initials: string;
  total: number;
  open: number;
  ongoing: number;
  aging: number; // > 60 days
  newMtd: number;
  band: WorkloadBand;
}

/** OPS Plan awaiting / completed supervisor sign-off. */
export interface OpsPlan {
  id: string; // e.g. "OPS-2025-0417"
  title: string;
  detective: string;
  submittedDate: string; // ISO date
  risk: RiskLevel;
  status: "Pending" | "Signed" | "Returned";
  summary: string;
  // Populated once signed:
  signedBy?: string;
  signedAt?: string; // ISO datetime
  comments?: string;
  // The one-page OPS plan PDF the investigator attached (base64), if any.
  fileName?: string;
  pdfBase64?: string;
}

/**
 * A case review package pushed by an investigator: Case Overview + Reports +
 * Case Notes rendered into one PDF, sent up for the supervisor to Approve or
 * Return with corrections. `id` IS the delivery id, so the decision RPC
 * (action:delivery:decision) can route straight back to the sender.
 */
export interface CaseReview {
  id: string;
  caseNumber: string;
  title: string;
  detective: string;
  badge: string;
  sections: string[]; // which parts of the case the package includes
  note: string; // free-text note from the investigator, may be empty
  submittedDate: string; // ISO datetime
  status: "Pending" | "Approved" | "Returned";
  // The packaged case-review PDF the investigator attached (base64), if any.
  fileName?: string;
  pdfBase64?: string;
  // Populated once decided:
  decidedBy?: string;
  decidedAt?: string; // ISO datetime
  comments?: string;
}

export type AlertSeverity = "critical" | "warning" | "info";

export type AlertCategory =
  | "OPS Approval"
  | "Aging Cases"
  | "Workload"
  | "Overdue Tasks"
  | "Case Event"
  | "Recovery"
  | "Kit Compliance";

export interface Alert {
  id: string;
  severity: AlertSeverity;
  category: AlertCategory;
  title: string;
  detail: string;
  time: string; // human label
}
