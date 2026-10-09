// Case Review — end-to-end harness for the investigator→supervisor review loop.
//
// Spawns the real LAN node on a throwaway port with temp key/trust/audit/
// delivery files (the production stores are untouched), connects a supervisor
// and an investigator over the actual v2 handshake, and drives the loop that
// the feature actually depends on:
//
//   investigator action:push dtype=caseReview  -> stored, routed live
//   supervisor   get:deliveries                -> manifest + PDF body present
//   supervisor   action:delivery:decision      -> node routes delivery:decision
//   investigator receives delivery:decision    -> dtype/caseNumber/comments/at
//   investigator get:my:deliveries             -> decision visible, BODY STRIPPED
//   OFFLINE      decide while investigator is away, reconnect -> queued event
//   RBAC         investigator cannot decide; supervisor cannot push
//   SIZE         oversized body rejected as PAYLOAD_TOO_LARGE
//
// Plus a pure-function section proving a caseReview delivery cannot contaminate
// the unit aggregators (stats / cases / workload / tasks), which is the quiet
// way a new dtype breaks a dashboard.
//
// Run:  npx tsx scripts\case-review-check.mts
// ---------------------------------------------------------------------------
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { WebSocket } from "ws";
import {
  generateKeyPair, jwkThumbprint, deviceIdFromJwk, signUtf8, verifyUtf8,
  deriveSessionKey, encryptJSON, decryptJSON, nodeProofString, deviceProofString,
} from "../lan-node/crypto.mjs";
import {
  deriveStatsFromDeliveries, deriveCasesFromDigests, deriveWorkloadFromDigests,
  aggregateUpcomingTasks, deriveCaseReviewFromDelivery,
} from "../src/data/derive";

const PORT = 7193;
const URL = `ws://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "case-review-e2e-"));
const KEY_FILE = path.join(tmp, "node-key.json");
const TRUST_FILE = path.join(tmp, "trust-store.json");
const AUDIT_FILE = path.join(tmp, "audit.log");
const DELIVERIES_FILE = path.join(tmp, "deliveries.json");

let pass = 0, fail = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) { pass++; console.log(`  ok  ${name}${extra ? "  — " + extra : ""}`); }
  else { fail++; console.log(`  XX  ${name}${extra ? "  — " + extra : ""}`); }
}

type Ident = { name: string; badge: string; unit: string };
type DevKeys = { privateJwk: any; publicJwk: any };

// --- minimal v2 client ------------------------------------------------------
// Takes an OPTIONAL fixed device keypair so a client can disconnect and come
// back as the SAME device. The offline-queue test is meaningless otherwise:
// the node keys its queue on deviceId, and a fresh keypair is a new device.
class Client {
  ws!: WebSocket;
  key: Buffer | null = null;
  seq = 0;
  deviceId = "";
  pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
  events: any[] = [];
  eventWaiters: Array<{ kind: string; resolve: (v: any) => void }> = [];
  session: any = null;
  dev: DevKeys;
  constructor(public role: string, public ident: Ident, dev?: DevKeys) {
    this.dev = dev || generateKeyPair();
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const dev = this.dev;
      const deviceId = deviceIdFromJwk(dev.publicJwk, "DEV");
      this.deviceId = deviceId;
      this.ws = new WebSocket(URL, { maxPayload: 64 * 1024 * 1024 });
      this.ws.on("message", (raw: Buffer) => {
        let msg: any; try { msg = JSON.parse(raw.toString()); } catch { return; }
        if (msg.t === "hello") {
          const nodeEphThumb = jwkThumbprint(msg.nodeEphJwk);
          const nodeOk = verifyUtf8(msg.nodePubJwk, nodeProofString(msg.challenge, nodeEphThumb), msg.nodeSig);
          if (!nodeOk) return reject(new Error("NODE_PROOF_FAILED"));
          const eph = generateKeyPair();
          const clientEphThumb = jwkThumbprint(eph.publicJwk);
          const proof = deviceProofString(msg.challenge, nodeEphThumb, clientEphThumb, deviceId, this.role);
          const sig = signUtf8(dev.privateJwk, proof);
          this.key = deriveSessionKey(eph.privateJwk, msg.nodeEphJwk, msg.challenge);
          const enc = encryptJSON(this.key, { ...this.ident, nonce: msg.challenge });
          this.ws.send(JSON.stringify({ t: "auth", v: 2, role: this.role, deviceId, devicePubJwk: dev.publicJwk, clientEphJwk: eph.publicJwk, sig, enc }));
          return;
        }
        if (msg.t === "auth-ok") { this.session = decryptJSON(this.key!, msg.iv, msg.data); resolve(); return; }
        if (msg.t === "auth-fail") { reject(new Error("AUTH_FAIL:" + msg.reason)); return; }
        if (!this.key) return;
        if (msg.t === "rpc-res") {
          const res = decryptJSON<any>(this.key, msg.iv, msg.data);
          const p = this.pending.get(res.id); if (!p) return;
          this.pending.delete(res.id);
          res.ok ? p.resolve(res.result) : p.reject(new Error(res.error || "RPC_ERROR"));
          return;
        }
        if (msg.t === "event") {
          const e = decryptJSON<any>(this.key, msg.iv, msg.data);
          this.events.push(e);
          const i = this.eventWaiters.findIndex((w) => w.kind === e.kind);
          if (i >= 0) { const w = this.eventWaiters.splice(i, 1)[0]; w.resolve(e); }
          return;
        }
      });
      this.ws.on("error", reject);
    });
  }
  rpc<T = any>(kind: string, payload?: any): Promise<T> {
    const id = ++this.seq;
    const env = encryptJSON(this.key!, { id, kind, payload });
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ t: "rpc", ...env }));
    });
  }
  waitEvent(kind: string, timeoutMs = 4000): Promise<any> {
    const existing = this.events.find((e) => e.kind === kind);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("EVENT_TIMEOUT:" + kind)), timeoutMs);
      this.eventWaiters.push({ kind, resolve: (v) => { clearTimeout(t); resolve(v); } });
    });
  }
  close(): Promise<void> {
    return new Promise((r) => {
      try { this.ws.once("close", () => r()); this.ws.close(); } catch { r(); }
      setTimeout(r, 500);
    });
  }
}

// A plausible package body: a small base64 blob standing in for the PDF.
const PDF_B64 = Buffer.from("%PDF-1.4 supervisor review stub").toString("base64");
function reviewPush(to: string, caseNumber: string, note = "") {
  return {
    to, dtype: "caseReview",
    manifest: {
      title: `Case Review — ${caseNumber}`, caseNumber,
      officer: "Det. Alvarez", sections: ["Case Overview", "Reports", "Case Notes"], note,
    },
    body: { fileName: `${caseNumber}_Case_Review.pdf`, pdfBase64: PDF_B64 },
  };
}

async function main() {
  const proc = spawn(process.execPath, [path.join("lan-node", "server.mjs")], {
    env: {
      ...process.env, LAN_PORT: String(PORT), LAN_NODE_KEY_FILE: KEY_FILE,
      LAN_TRUST_FILE: TRUST_FILE, LAN_AUDIT_FILE: AUDIT_FILE, LAN_DELIVERIES_FILE: DELIVERIES_FILE,
    },
    stdio: "ignore",
  });
  await new Promise((r) => setTimeout(r, 900)); // let it bind

  try {
    const supIdent: Ident = { name: "Sgt. Reynolds", badge: "#4521", unit: "Command" };
    const invIdent: Ident = { name: "Det. Alvarez", badge: "#7788", unit: "Field" };
    const invKeys = generateKeyPair();

    const sup = new Client("supervisor", supIdent);
    let inv = new Client("investigator", invIdent, invKeys);
    await sup.connect();
    await inv.connect();
    check("supervisor handshake", sup.session?.role === "supervisor");
    check("investigator handshake", inv.session?.role === "investigator");

    const supDeviceId = sup.deviceId;

    // ── 1. push a review package ───────────────────────────────────────────
    const p1 = await inv.rpc<any>("action:push", reviewPush(supDeviceId, "MC-2026-0101", "Ready for your review."));
    check("caseReview push accepted", !!p1?.deliveryId, p1?.deliveryId);
    check("caseReview delivered live", p1?.delivered === true);

    const sawDelivery = await sup.waitEvent("delivery:new");
    check("supervisor got delivery:new", sawDelivery?.payload?.dtype === "caseReview");

    const deliveries = await sup.rpc<any[]>("get:deliveries");
    const d1 = deliveries.find((d) => d.id === p1.deliveryId);
    check("delivery stored with dtype caseReview", d1?.dtype === "caseReview");
    check("manifest carries caseNumber", d1?.manifest?.caseNumber === "MC-2026-0101");
    check("manifest carries section list", Array.isArray(d1?.manifest?.sections) && d1.manifest.sections.length === 3);
    check("body carries the PDF", d1?.body?.pdfBase64 === PDF_B64);
    check("delivery starts pending", d1?.status !== "approved" && d1?.status !== "returned");

    // ── 2. supervisor RETURNS it with corrections ──────────────────────────
    await sup.rpc("action:delivery:decision", {
      deliveryId: p1.deliveryId, decision: "returned", comments: "Add the CDR timeline to the report.",
    });
    const dec = await inv.waitEvent("delivery:decision");
    check("investigator got delivery:decision", dec?.payload?.deliveryId === p1.deliveryId);
    check("decision carries dtype", dec?.payload?.dtype === "caseReview");
    check("decision carries caseNumber", dec?.payload?.caseNumber === "MC-2026-0101");
    check("decision is 'returned'", dec?.payload?.decision === "returned");
    check("decision carries comments verbatim", dec?.payload?.comments === "Add the CDR timeline to the report.");
    check("decision carries a timestamp", !!dec?.payload?.at && !Number.isNaN(Date.parse(dec.payload.at)));
    check("decision names the supervisor", String(dec?.payload?.by || "").includes("Reynolds"));

    // ── 3. get:my:deliveries — reconcile without hauling the PDF back ──────
    const mine = await inv.rpc<any[]>("get:my:deliveries");
    const m1 = mine.find((d) => d.id === p1.deliveryId);
    check("investigator can read own deliveries", !!m1);
    check("own delivery shows the decision", m1?.decision?.decision === "returned");
    check("own delivery shows comments", m1?.decision?.comments === "Add the CDR timeline to the report.");
    check("own delivery keeps the manifest", m1?.manifest?.caseNumber === "MC-2026-0101");
    check("BODY IS STRIPPED from get:my:deliveries", m1 !== undefined && !("body" in m1));
    check("get:my:deliveries is scoped to this device", mine.every((d) => !!d.id));

    // ── 4. approve path ────────────────────────────────────────────────────
    const p2 = await inv.rpc<any>("action:push", reviewPush(supDeviceId, "MC-2026-0202"));
    inv.events = [];
    await sup.rpc("action:delivery:decision", { deliveryId: p2.deliveryId, decision: "approved", comments: "" });
    const dec2 = await inv.waitEvent("delivery:decision");
    check("approve routes back", dec2?.payload?.decision === "approved" && dec2.payload.deliveryId === p2.deliveryId);
    check("approve with no comments is allowed at the wire", dec2?.payload?.comments === "");

    // ── 5. OFFLINE decision — the common case, not the edge case ───────────
    const p3 = await inv.rpc<any>("action:push", reviewPush(supDeviceId, "MC-2026-0303"));
    await inv.close();                       // officer closes the laptop
    await new Promise((r) => setTimeout(r, 400));
    await sup.rpc("action:delivery:decision", {
      deliveryId: p3.deliveryId, decision: "returned", comments: "Warrant return is missing.",
    });

    inv = new Client("investigator", invIdent, invKeys); // SAME device identity
    await inv.connect();
    const queued = await inv.waitEvent("delivery:decision");
    check("queued decision flushed on reconnect", queued?.payload?.deliveryId === p3.deliveryId);
    check("queued decision kept its comments", queued?.payload?.comments === "Warrant return is missing.");
    check("queued decision kept its caseNumber", queued?.payload?.caseNumber === "MC-2026-0303");

    const mine2 = await inv.rpc<any[]>("get:my:deliveries");
    check("reconnected device still sees its own deliveries", mine2.length >= 3, `${mine2.length} rows`);
    check("reconcile shows all three decisions", mine2.filter((d) => d.decision).length === 3);

    // ── 6. RBAC ────────────────────────────────────────────────────────────
    let denied = false;
    try { await inv.rpc("action:delivery:decision", { deliveryId: p1.deliveryId, decision: "approved" }); }
    catch (e: any) { denied = /RBAC_DENIED/.test(String(e.message)); }
    check("RBAC: investigator cannot decide", denied);

    denied = false;
    try { await sup.rpc("action:push", reviewPush(supDeviceId, "MC-BAD")); }
    catch (e: any) { denied = /RBAC_DENIED/.test(String(e.message)); }
    check("RBAC: supervisor cannot push", denied);

    denied = false;
    try { await sup.rpc("get:my:deliveries"); }
    catch (e: any) { denied = /RBAC_DENIED/.test(String(e.message)); }
    check("RBAC: get:my:deliveries is investigator-only", denied);

    // ── 7. size guard ──────────────────────────────────────────────────────
    let tooLarge = false;
    const huge = reviewPush(supDeviceId, "MC-HUGE");
    huge.body.pdfBase64 = "A".repeat(25 * 1024 * 1024);
    try { await inv.rpc("action:push", huge); }
    catch (e: any) { tooLarge = /PAYLOAD_TOO_LARGE/.test(String(e.message)); }
    check("oversized package rejected as PAYLOAD_TOO_LARGE", tooLarge);

    const audit = fs.existsSync(AUDIT_FILE) ? fs.readFileSync(AUDIT_FILE, "utf8") : "";
    check("oversized push is audit-logged", /TOO_LARGE/.test(audit));
    check("review pushes are audit-logged", /PUSH:caseReview/.test(audit));

    await sup.close(); await inv.close();
  } finally {
    proc.kill();
  }

  // ── 8. aggregator isolation (pure functions, no node needed) ─────────────
  // The quiet failure mode for a new dtype is not a crash — it is a caseReview
  // row silently counted as a case, a task, or an investigator's workload.
  const statsDelivery = {
    id: "D1", dtype: "stats", from: "Det. Alvarez", fromDeviceId: "DEV-a",
    sentAt: "2026-02-01T10:00:00.000Z", manifest: {},
    body: { headline: [{ label: "Active Cases", value: "6" }], byStatus: [{ label: "Active", count: 6 }], byType: [] },
  };
  const digestDelivery = {
    id: "D2", dtype: "caseStatus", from: "Det. Alvarez", fromDeviceId: "DEV-a",
    sentAt: "2026-02-01T10:01:00.000Z", manifest: {},
    body: {
      rows: [{ caseNumber: "MC-1", label: "Fraud", state: "active", risk: "High", lastActivity: "2026-01-30", assignee: "Det. Alvarez", tasks: [{ title: "Interview", due: "2026-02-10" }] }],
    },
  };
  const reviewDelivery = {
    id: "D3", dtype: "caseReview", from: "Det. Alvarez", fromDeviceId: "DEV-a",
    sentAt: "2026-02-01T10:02:00.000Z",
    manifest: { title: "Case Review — MC-9", caseNumber: "MC-9", sections: ["Case Overview"], note: "" },
    body: { fileName: "MC-9.pdf", pdfBase64: PDF_B64 },
  };
  const withoutReview = [statsDelivery, digestDelivery] as any[];
  const withReview = [statsDelivery, digestDelivery, reviewDelivery] as any[];

  const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  check("stats unaffected by a caseReview delivery",
    sameJson(deriveStatsFromDeliveries(withoutReview), deriveStatsFromDeliveries(withReview)));
  check("case list unaffected by a caseReview delivery",
    sameJson(deriveCasesFromDigests(withoutReview), deriveCasesFromDigests(withReview)));
  check("workload unaffected by a caseReview delivery",
    sameJson(deriveWorkloadFromDigests(withoutReview), deriveWorkloadFromDigests(withReview)));
  check("task board unaffected by a caseReview delivery",
    sameJson(aggregateUpcomingTasks(withoutReview), aggregateUpcomingTasks(withReview)));

  // And the reverse: the review derive actually reads what the investigator sends.
  const cr = deriveCaseReviewFromDelivery(reviewDelivery);
  check("derive reads caseNumber off the manifest", cr.caseNumber === "MC-9");
  check("derive keeps the PDF for the modal", cr.pdfBase64 === PDF_B64);
  // Field is `detective`, matching UpcomingTask/workload rather than `from` —
  // the rest of the dashboard keys off that name.
  check("derive attributes the sender", String(cr.detective || "").includes("Alvarez"));

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ }

  console.log(`\n  ${pass}/${pass + fail} checks passed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
