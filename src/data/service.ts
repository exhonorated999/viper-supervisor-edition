// ---------------------------------------------------------------------------
// Data service boundary.
//
// The SINGLE seam between the UI and the data source. It now flows through the
// encrypted LAN client (src/lan/client.ts):
//   - reads  -> lanClient.request(...)  with cache + bundled-mock fallback so
//               the UI never hangs when the node is unreachable (offline-tolerant)
//   - writes -> lanClient.action(...)   queued offline, flushed on reconnect;
//               applied optimistically so the UI stays responsive.
// When the real investigator-device transport replaces the node, nothing here
// or in the UI changes — only the wire endpoint.
// ---------------------------------------------------------------------------

import type {
  Stats,
  CaseStatus,
  InvestigatorWorkload,
  OpsPlan,
  CaseReview,
  Alert,
  UpcomingTask,
  InvestigatorCheckin,
} from "../types";
import {
  mockStats,
  mockCases,
  mockWorkload,
  mockOpsPlans,
  mockSignedPlans,
  mockAlerts,
} from "./mock";
import { lanClient } from "../lan/client";
import { loadIdentity, saveIdentity } from "./identity";
import type { SupervisorIdentity } from "./identity";
import { getDeviceKey, getDeviceIdSync } from "../lan/devicekey";
import { deriveStatsFromDeliveries, deriveCasesFromDigests, deriveWorkloadFromDigests, deriveOpsPlanFromDelivery, deriveCaseReviewFromDelivery, normalizeSenderName, aggregateMetricPeriods, aggregateUpcomingTasks, deriveCheckins } from "./derive";
import { emptyPeriodMetrics, type PeriodMetrics } from "./periods";

export type { PeriodMetrics, PeriodKey, SecondaryPeriod } from "./periods";

export type { SupervisorIdentity } from "./identity";

/** A trusted device as seen by the LAN node's trust store. */
export interface TrustedDevice {
  deviceId: string;
  role: string;
  name: string;
  badge: string;
  unit: string;
  firstSeen: string;
  lastSeen: string;
  revoked: boolean;
  online: boolean;
}

/** A dataset/OPS-plan/case-review pushed from an investigator device to this supervisor. */
export type DeliveryType = "stats" | "caseStatus" | "opsPlan" | "caseReview";

export interface Delivery {
  id: string;
  dtype: DeliveryType;
  from: string; // investigator name
  fromBadge: string;
  fromDeviceId: string;
  to: string; // supervisor deviceId
  manifest: Record<string, any>; // small summary (title, caseNumber, counts…)
  body: any; // stats JSON / digest rows / { pdfBase64, fileName }
  sentAt: string;
  status: "unread" | "read" | "approved" | "returned";
  decision?: { by: string; decision: string; comments: string; at: string };
}

export interface AuditEntry {
  ts: string;
  actor: string;
  role: string;
  action: string;
  target?: string;
  result: string;
}

const CACHE_KEY = "viper.lan.cache.v1";

type Cache = {
  stats?: Stats;
  cases?: CaseStatus[];
  workload?: InvestigatorWorkload[];
  opsPending?: OpsPlan[];
  opsSigned?: OpsPlan[];
  reviewPending?: CaseReview[];
  reviewResolved?: CaseReview[];
  alerts?: Alert[];
  metricValues?: Record<string, number>;
  metricPeriods?: PeriodMetrics;
  upcomingTasks?: UpcomingTask[];
  checkins?: InvestigatorCheckin[];
};

let cache: Cache = loadCache();

function loadCache(): Cache {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as Cache) : {};
  } catch {
    return {};
  }
}

function persist() {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* ignore quota / availability */
  }
}

let started = false;

async function read<K extends keyof Cache, T>(
  kind: string,
  cacheKey: K,
  fallback: T
): Promise<T> {
  // Give the handshake a brief window on first paint, then fall back.
  await lanClient.waitForConnected(2500);
  try {
    const v = await lanClient.request<T>(kind);
    (cache as Record<string, unknown>)[cacheKey as string] = v;
    persist();
    return v;
  } catch {
    return ((cache as Record<string, unknown>)[cacheKey as string] as T) ?? fallback;
  }
}

/**
 * Like read(), but builds the value from this supervisor's whole inbox.
 *
 * NOTE — this deliberately hands the derive function EVERY delivery rather
 * than one. The previous version picked the single most-recent delivery of a
 * given type, which meant the last investigator to press Push replaced the
 * entire unit's figures: with three detectives sharing, Reports showed one
 * detective's numbers and silently dropped the other two. The per-sender
 * reduction now lives in `derive` (see latestPerSender), which is the only
 * place that knows how to tell two investigators apart.
 *
 * Falls back to the plain RPC / cache / mock when the inbox can't be read.
 */
async function readAcrossUnit<K extends keyof Cache, T>(
  rpcKind: string,
  cacheKey: K,
  fallback: T,
  derive: (deliveries: Delivery[]) => T
): Promise<T> {
  await lanClient.waitForConnected(2500);
  try {
    const deliveries = await lanClient.request<Delivery[]>("get:deliveries");
    if (Array.isArray(deliveries) && deliveries.length) {
      const v = derive(deliveries);
      (cache as Record<string, unknown>)[cacheKey as string] = v;
      persist();
      return v;
    }
  } catch {
    /* fall through to the plain RPC / cache / mock */
  }
  return read(rpcKind, cacheKey, fallback);
}

/**
 * Build the supervisor's OPS-plan worklists from the inbox. Every opsPlan
 * delivery is reshaped into an OpsPlan; "pending" returns the ones still
 * awaiting a decision (newest first), "resolved" returns the signed/returned
 * ones. Falls back to the cached list / mock when offline. This is what makes
 * a pushed "Send for Approval" actually surface on the Dashboard + OPS Plans
 * screen (not only in the raw Inbox).
 */
async function readOpsPlans(which: "pending" | "resolved"): Promise<OpsPlan[]> {
  const cacheKey = which === "pending" ? "opsPending" : "opsSigned";
  const fallback = which === "pending" ? mockOpsPlans : mockSignedPlans;
  await lanClient.waitForConnected(2500);
  try {
    const deliveries = await lanClient.request<Delivery[]>("get:deliveries");
    const ops = deliveries
      .filter((d) => d.dtype === "opsPlan")
      .sort((a, b) => b.sentAt.localeCompare(a.sentAt)); // newest first

    let list: OpsPlan[];
    if (which === "pending") {
      // An investigator who re-sends the same case's OPS plan creates a new
      // delivery each time — collapse those so only the LATEST still-pending
      // submission per (case + sender) shows up for approval. Resolved
      // (approved/returned) submissions are excluded here.
      const pending = ops.filter(
        (d) => d.status !== "approved" && d.status !== "returned"
      );
      const seen = new Set<string>();
      const deduped: Delivery[] = [];
      for (const d of pending) {
        const key =
          (d.manifest?.caseNumber || d.manifest?.title || d.id) +
          "::" +
          (d.fromDeviceId || d.from || "");
        if (seen.has(key)) continue;
        seen.add(key);
        deduped.push(d);
      }
      list = deduped.map((d) => deriveOpsPlanFromDelivery(d));
    } else {
      list = ops
        .filter((d) => d.status === "approved" || d.status === "returned")
        .map((d) => deriveOpsPlanFromDelivery(d));
    }
    // Keep the (potentially multi-MB) PDF only on the in-memory objects the
    // modal opens — strip it from the localStorage cache to stay well under
    // the storage quota.
    (cache as Record<string, unknown>)[cacheKey] = list.map((p) => ({
      ...p,
      pdfBase64: undefined,
    }));
    persist();
    return list;
  } catch {
    return ((cache as Record<string, unknown>)[cacheKey] as OpsPlan[]) ?? fallback;
  }
}

/**
 * Build the supervisor's case-review worklists from the inbox. Same shape of
 * problem as readOpsPlans: every caseReview delivery is reshaped into a
 * CaseReview; "pending" returns the ones still awaiting a decision (newest
 * first), "resolved" returns the approved/returned ones. Falls back to the
 * cached list / EMPTY — fabricated case packages are the kind of thing a
 * supervisor could act on, so there is deliberately no mock data here (same
 * reasoning as getUpcomingTasks).
 */
async function readCaseReviews(which: "pending" | "resolved"): Promise<CaseReview[]> {
  const cacheKey = which === "pending" ? "reviewPending" : "reviewResolved";
  await lanClient.waitForConnected(2500);
  try {
    const deliveries = await lanClient.request<Delivery[]>("get:deliveries");
    const reviews = deliveries
      .filter((d) => d.dtype === "caseReview")
      .sort((a, b) => b.sentAt.localeCompare(a.sentAt)); // newest first

    let list: CaseReview[];
    if (which === "pending") {
      // An investigator who re-sends a corrected package creates a new
      // delivery each time — collapse those so only the LATEST still-pending
      // submission per (case + sender) shows up for approval.
      const pending = reviews.filter(
        (d) => d.status !== "approved" && d.status !== "returned"
      );
      const seen = new Set<string>();
      const deduped: Delivery[] = [];
      for (const d of pending) {
        // Sender half of the key is the DISPLAY NAME, not fromDeviceId — a
        // device id is per-install, so a reinstall would otherwise surface
        // the same pending package twice (the same lesson as
        // latestDigestPerSender). Name collisions are rarer and visible.
        const sender = normalizeSenderName(d.from) || d.fromDeviceId || d.id;
        const key =
          String(d.manifest?.caseNumber || d.manifest?.title || d.id)
            .trim()
            .toLowerCase() +
          "::" +
          sender;
        if (seen.has(key)) continue;
        seen.add(key);
        deduped.push(d);
      }
      list = deduped.map((d) => deriveCaseReviewFromDelivery(d));
    } else {
      list = reviews
        .filter((d) => d.status === "approved" || d.status === "returned")
        .map((d) => deriveCaseReviewFromDelivery(d));
    }
    // Keep the (potentially multi-MB) PDF only on the in-memory objects the
    // modal opens — strip it from the localStorage cache to stay well under
    // the storage quota.
    (cache as Record<string, unknown>)[cacheKey] = list.map((r) => ({
      ...r,
      pdfBase64: undefined,
    }));
    persist();
    return list;
  } catch {
    return ((cache as Record<string, unknown>)[cacheKey] as CaseReview[]) ?? [];
  }
}

export const dataService = {
  /** Begin connecting to the LAN node (idempotent). */
  start() {
    if (started) return;
    started = true;
    // Register this machine under its Settings identity before connecting so
    // investigators see the correct name/unit in their push picker.
    const id = loadIdentity();
    lanClient.setIdentity({ role: "supervisor", ...id });
    // Warm the device key so the deviceId is available to the Settings UI.
    getDeviceKey().catch(() => {});
    lanClient.connect();
  },

  /** Expose the client for connection-state / live-event subscriptions. */
  lan: lanClient,

  getStats() {
    return readAcrossUnit("get:stats", "stats", mockStats, (ds) =>
      deriveStatsFromDeliveries(ds)
    );
  },
  getCases() {
    return readAcrossUnit("get:cases", "cases", mockCases, (ds) =>
      deriveCasesFromDigests(ds)
    );
  },
  getWorkload() {
    return readAcrossUnit("get:workload", "workload", mockWorkload, (ds) =>
      deriveWorkloadFromDigests(ds)
    );
  },
  getPendingOpsPlans() {
    return readOpsPlans("pending");
  },
  getSignedOpsPlans() {
    return readOpsPlans("resolved");
  },
  getPendingCaseReviews() {
    return readCaseReviews("pending");
  },
  getResolvedCaseReviews() {
    return readCaseReviews("resolved");
  },
  getAlerts() {
    return read("get:alerts", "alerts", mockAlerts);
  },

  /**
   * Unit-wide shared task list for the Upcoming Tasks panel.
   *
   * Deliberately falls back to an EMPTY list rather than mock data. Every
   * other panel can show sample rows harmlessly, but fabricated court dates
   * and interview deadlines are the kind of thing a supervisor could act on,
   * so an empty state ("no investigator has shared tasks") is the only honest
   * answer when nothing has been pushed.
   */
  async getUpcomingTasks(): Promise<UpcomingTask[]> {
    await lanClient.waitForConnected(2500);
    try {
      const deliveries = await lanClient.request<Delivery[]>("get:deliveries");
      const list = aggregateUpcomingTasks(deliveries);
      cache.upcomingTasks = list;
      persist();
      return list;
    } catch {
      return cache.upcomingTasks ?? [];
    }
  },

  /**
   * Per-investigator check-in times (last stats push, last case-status push)
   * for the Investigator Check-ins panel. Empty when nothing has been pushed —
   * no mock data, because a fake "pushed today" would hide a quiet officer.
   */
  async getCheckins(): Promise<InvestigatorCheckin[]> {
    await lanClient.waitForConnected(2500);
    try {
      const deliveries = await lanClient.request<Delivery[]>("get:deliveries");
      const list = deriveCheckins(deliveries);
      cache.checkins = list;
      persist();
      return list;
    } catch {
      return cache.checkins ?? [];
    }
  },

  /**
   * Unit-wide metric values ({ catalogKey -> number }) for the configurable
   * stat cards + Quick Stats panel. Sums the latest stats snapshot per
   * investigator (see derive.aggregateMetricValues). Falls back to the cached
   * deliveries when offline; empty object if nothing has been pushed yet.
   */
  async getMetricValues(): Promise<Record<string, number>> {
    const periods = await this.getMetricPeriods();
    return periods.buckets.allTime;
  },

  /**
   * Same unit-wide metrics, bucketed by CALENDAR reporting period
   * (month / quarter / year / all-time) so the dashboard can show month-to-date
   * beside a QTD or YTD figure. Investigators running a VIPER build that
   * predates period support contribute to all-time only and are listed in
   * `staleSenders`.
   */
  async getMetricPeriods(): Promise<PeriodMetrics> {
    await lanClient.waitForConnected(2500);
    try {
      const deliveries = await lanClient.request<Delivery[]>("get:deliveries");
      const periods = aggregateMetricPeriods(deliveries);
      cache.metricValues = periods.buckets.allTime;
      cache.metricPeriods = periods;
      persist();
      return periods;
    } catch {
      const cached = cache.metricPeriods as PeriodMetrics | undefined;
      if (cached?.buckets) return cached;
      // Very old cache (all-time only) — surface it as the all-time bucket.
      const fallback = emptyPeriodMetrics();
      fallback.buckets.allTime = (cache.metricValues as Record<string, number>) ?? {};
      return fallback;
    }
  },

  async getAudit(): Promise<AuditEntry[]> {
    try {
      return await lanClient.request<AuditEntry[]>("get:audit");
    } catch {
      return [];
    }
  },

  async getSupervisor(): Promise<SupervisorIdentity> {
    const id = loadIdentity();
    // Prefer the unit the node confirmed for this session, else Settings.
    return { ...id, unit: lanClient.session?.unit || id.unit };
  },

  /** Current registered identity (synchronous, for Settings form). */
  getIdentity(): SupervisorIdentity {
    return loadIdentity();
  },

  /** Persist a new identity and re-register with the LAN node. */
  updateIdentity(next: SupervisorIdentity): SupervisorIdentity {
    saveIdentity(next);
    lanClient.setIdentity({ role: "supervisor", ...next });
    return next;
  },

  /** This machine's stable deviceId (key fingerprint). */
  async getDeviceId(): Promise<string> {
    return (await getDeviceKey()).deviceId;
  },
  getDeviceIdSync(): string | null {
    return getDeviceIdSync();
  },

  // --- Secure-link config (node pin + URL) ---------------------------------
  getNodePin(): string | null { return lanClient.nodePin; },
  getNodeUrl(): string { return lanClient.nodeUrl; },
  setNodeUrl(url: string) { lanClient.setNodeUrl(url); },
  resetNodePin() { lanClient.resetNodePin(); },

  // --- Trust administration (supervisor) -----------------------------------
  async getTrustedDevices(): Promise<TrustedDevice[]> {
    try { return await lanClient.request<TrustedDevice[]>("get:trust"); }
    catch { return []; }
  },
  revokeDevice(deviceId: string): Promise<void> {
    lanClient.action("action:trust:revoke", { deviceId }).catch(() => {});
    return Promise.resolve();
  },
  unrevokeDevice(deviceId: string): Promise<void> {
    lanClient.action("action:trust:unrevoke", { deviceId }).catch(() => {});
    return Promise.resolve();
  },

  // --- Inbox (incoming deliveries from investigators) ----------------------

  /** Pull this supervisor's inbox from the node (cache-less; small payloads). */
  async getDeliveries(): Promise<Delivery[]> {
    try {
      return await lanClient.request<Delivery[]>("get:deliveries");
    } catch {
      return [];
    }
  },

  /** Mark a delivery as read. */
  ackDelivery(deliveryId: string): Promise<void> {
    lanClient.action("action:delivery:ack", { deliveryId }).catch(() => {});
    return Promise.resolve();
  },

  /** Approve or return an OPS-plan delivery; routes the decision back. */
  decideDelivery(
    deliveryId: string,
    decision: "approved" | "returned",
    comments: string
  ): Promise<void> {
    lanClient
      .action("action:delivery:decision", { deliveryId, decision, comments })
      .catch(() => {});
    return Promise.resolve();
  },

  /** Sign an OPS plan — optimistic locally, authoritative write over LAN. */
  signOpsPlan(
    plan: OpsPlan,
    signature: { signedBy: string; comments?: string }
  ): Promise<OpsPlan> {
    const signed: OpsPlan = {
      ...plan,
      status: "Signed",
      signedBy: signature.signedBy,
      signedAt: new Date().toISOString(),
      comments: signature.comments,
    };
    // plan.id IS the delivery id (deriveOpsPlanFromDelivery), so route the
    // approval through the same decision path the Inbox uses — this flips the
    // delivery to "approved" on the node and notifies the investigator.
    lanClient
      .action("action:delivery:decision", {
        deliveryId: plan.id,
        decision: "approved",
        comments: signature.comments || "",
      })
      .catch(() => {
        /* queued offline; flushed on reconnect */
      });
    return Promise.resolve(signed);
  },

  returnOpsPlan(plan: OpsPlan, comments: string): Promise<OpsPlan> {
    const returned: OpsPlan = { ...plan, status: "Returned", comments };
    lanClient
      .action("action:delivery:decision", {
        deliveryId: plan.id,
        decision: "returned",
        comments,
      })
      .catch(() => {});
    return Promise.resolve(returned);
  },

  /**
   * Approve or return a case-review package — optimistic locally,
   * authoritative write over LAN. review.id IS the delivery id
   * (deriveCaseReviewFromDelivery), so the decision routes back to the
   * investigator through the same path the Inbox uses. decidedBy is left to
   * the caller to display (it has the supervisor identity in hand), exactly
   * like returnOpsPlan.
   */
  decideCaseReview(
    review: CaseReview,
    decision: "approved" | "returned",
    comments: string
  ): Promise<CaseReview> {
    const updated: CaseReview = {
      ...review,
      status: decision === "approved" ? "Approved" : "Returned",
      decidedAt: new Date().toISOString(),
      comments,
    };
    lanClient
      .action("action:delivery:decision", {
        deliveryId: review.id,
        decision,
        comments,
      })
      .catch(() => {
        /* queued offline; flushed on reconnect */
      });
    return Promise.resolve(updated);
  },

  /** Live roster of investigators currently connected to the LAN node. */
  async getInvestigators(): Promise<{ deviceId: string; name: string; badge?: string; unit?: string }[]> {
    try {
      await lanClient.waitForConnected(2500);
      return await lanClient.request("get:investigators");
    } catch {
      return [];
    }
  },

  assignCase(input: {
    caseNumber: string;
    description: string;
    detective: string;
    priority?: string;
    note?: string;
    assignedDate?: string;
    to?: string | null;
  }): Promise<CaseStatus> {
    const newCase: CaseStatus = {
      caseNumber: input.caseNumber,
      detective: input.detective,
      state: "Open",
      caseType: "Unassigned",
      description: input.description,
      openedDate: input.assignedDate || new Date().toISOString().slice(0, 10),
      ageDays: 0,
      lastActivity: "New Case Assigned",
      lastActivityKind: "New Case",
      lastActivityDate: new Date().toISOString().slice(0, 10),
    };
    // Only push over the LAN when a target investigator device is supplied
    // (an on-network investigator). Off-system assignments never touch the wire.
    if (input.to) {
      lanClient.action("action:case:assign", input).catch(() => {});
    }
    return Promise.resolve(newCase);
  },

  /**
   * Deliberately attempt a forbidden action to demonstrate RBAC enforcement.
   * The node denies it (supervisors are read-only on case content) and writes
   * a DENIED entry to the audit log. Resolves with the denial reason.
   */
  async attemptForbiddenEdit(): Promise<string> {
    try {
      await lanClient.request("action:case:edit", { caseNumber: "MC-2025-0418" });
      return "UNEXPECTED_ALLOW";
    } catch (e: any) {
      return String(e?.message || e);
    }
  },
};
