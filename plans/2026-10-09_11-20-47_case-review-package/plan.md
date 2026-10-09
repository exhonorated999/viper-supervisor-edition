# Case Review Package — investigator → supervisor review loop

## Context

Investigators want to hand a *case* to their supervisor for review the same way they already hand
over an OPS plan: push it over the LAN, the supervisor reads it, then either **approves** it or
**returns it with corrections**. Both sides get a notification.

Case content/evidence never crosses the wire — that is the product rule and the file sizes make it
impossible anyway. What crosses is a single generated PDF built from a **bounded set of text
sections**.

**v1 scope (user-confirmed): Case Overview, Reports, Case Notes.** No warrants, no evidence, no
file attachments.

## Decisions taken (user-confirmed)

1. **Contents** — Case Overview + Reports + Case Notes only. Warrants and any file attachments are
   deferred. This keeps the payload a single small PDF and avoids the out-of-band blob store that
   attachments would have forced (see "Why no attachments" below).
2. **Approval does not mutate the case.** A decision is advisory. It surfaces as a notification on
   the investigator's main dashboard and is **logged into the case's Overview section** so the
   record persists after the toast is gone. Nothing about case status, locking, or workflow changes.
3. **Supervisor UI** — a dedicated **Case Review** page. The dashboard surface is folded into the
   existing "OPS Plans Pending Approval" panel rather than adding a second panel.

## Why no attachments in v1 (recorded so it isn't re-litigated later)

`lan-node/server.mjs` stores every delivery **body inline** in `deliveries.json`, rewrites that file
in full on every push (`saveDeliveries()` = `JSON.stringify([...deliveries.values()])`), loads it
whole at boot, and `get:deliveries` ships **all** bodies to the renderer. Since the recent
aggregation fix, Dashboard / Cases / Reports / Task Board all call `get:deliveries` on load.

Multi-MB warrant PDFs inline would therefore drag tens of MB across the IPC boundary on every
dashboard paint. Attachments require an out-of-band blob store (`userData/lan-node/packages/<id>/`
plus a `get:package:file` RPC) before they are safe. A 3-section text PDF is typically well under
1 MB, so v1 can safely follow the existing `opsPlan` inline pattern.

## What already exists (confirmed in code, not assumed)

### The review loop is already generic — no new protocol verbs needed
`lan-node/server.mjs`:
- `action:push` (line 322) accepts **any** `dtype`; nothing validates it. Stores
  `{id, dtype, from, fromBadge, fromDeviceId, to, manifest, body, sentAt, status}`.
- `action:delivery:decision` (line 358) sets `status` to `approved`/`returned`, records
  `{by, decision, comments, at}`, audit-logs, and pushes `delivery:decision` to `d.fromDeviceId`.
  **This is already the approve / return-with-corrections channel.**
- `action:delivery:ack` (line 352) marks read.
- RBAC (lines 163/179): `action:delivery:decision` supervisor-only, `action:push` investigator-only.
  Correct as-is.

### Gaps that must be closed
- **G1 — the investigator never hears the decision.** `supervisor-link-main.js:183` broadcasts every
  node event as `supervisor-link:event`, but `supervisor-link-ui.js:1279` only handles
  `icac:assign:new` and `case:assign:new`. `delivery:decision` is dropped. Today an OPS-plan
  approval notifies nobody. This is the "send it back with corrections" half of the request.
- **G2 — decisions made while the investigator is offline are lost.** `sendToDevice` only fires for a
  live socket. ICAC/case assignments have `pendingQueue` + a `get:*:assignments` reconcile RPC;
  deliveries have neither in the investigator direction.
- **G3 — the decision payload has no case number.** It sends `title: d.manifest?.title` only. Logging
  into the right case's Overview needs `caseNumber`.
- **G4 — `Inbox.tsx` crashes on an unknown dtype.** Line 5 `TYPE_META` is
  `Record<DeliveryType, …>`; line 82 does `TYPE_META[d.dtype].label` with no guard.

### Patterns to mirror
Supervisor:
- `src/data/service.ts:174 readOpsPlans()` — filter by dtype, dedupe by (case + sender), split
  pending/resolved, **strip `pdfBase64` from the localStorage cache** (line 211) to stay under quota.
- `src/OpsPlans.tsx` — Pending / Resolved panels + Review button.
- `src/OpsPlanModal.tsx` — `openPdf()` base64 → Blob → new tab; Approve vs Return;
  **return requires comments** (keep that rule).
- `src/App.tsx:92` — unread badge + `delivery-notice` toast off `delivery:new`.
- `src/Dashboard.tsx:440` — "OPS Plans Pending Approval" panel.

Investigator:
- `sendOpsPlanForApproval()` (`case-detail-with-analytics.html:32756`) — generate PDF first via
  `generateOpsPlanReport({returnPdf:true}) → {success, base64, fileName}`, then
  `SupervisorLink.openPushDialog({mode:'opsplan', ops})`. **Exact template for this feature.**
- `openPushDialog` (`supervisor-link-ui.js:558`) — node auto-discovery, roster picker, TOFU pin
  status, diagnostics, per-item push. `mode:'opsplan'` (line 722) is the branch to copy.
- `generateCaseReportPDF(dataTabs, includeFilesList)` (line 3306) — builds the cover/TOC/per-section
  PDF already. Ends at line 4647 `doc.output('arraybuffer')` → `electronAPI.saveDAExport`.
- `renderContributionsPanel()` (line 15098) — a panel that returns `''` when empty, rendered first
  inside `renderOverviewTab()` (line 6352). The template for the Overview review log.
- `renderBellDropdown()` (`index.html:7836`) — sections driven by
  `SupervisorLink.getInboxCounts()` + `renderXInto(container)`. Template for a third section.

## Scope & Non-Goals

**In scope (v1)**
- Investigator: pick sections (Overview / Reports / Notes) + optional note → generate one PDF →
  push as `dtype:"caseReview"`.
- Supervisor: dedicated **Case Review** page (Pending / Resolved), modal with PDF viewer and
  Approve / Return-with-comments; pending items folded into the Dashboard's approvals panel.
- Investigator: dashboard bell notification of the decision **and** a persistent log entry in the
  case Overview.

**Explicitly deferred**
- Warrants, evidence, and any file attachments (needs the out-of-band blob store).
- Any mutation of case status/workflow on approval.
- Resubmission threading (a corrected re-push is simply a new delivery; the Case Review page dedupes
  to the newest pending per case+sender, same as OPS plans).
- Supervisor-initiated review requests.

## Implementation Plan

### Phase 0 — branch hygiene
`C:\Users\JUSTI\Workspace\VIPER` is currently on **`master`**, but project convention is to work on
**`feature/supervisor-link`**. Check out that branch (and rebase it on master if it has drifted)
before touching any VIPER file. Supervisor Edition stays on `master` (currently at `0213a16`,
ahead 1 and unpushed — leave it unpushed).

### Phase 1 — LAN node (`viper_supervisor_edition/lan-node/server.mjs`)
Small, additive, backward-compatible.
1. `action:delivery:decision` → include `caseNumber: d.manifest?.caseNumber || ""` and
   `dtype: d.dtype` in the `delivery:decision` payload. **(G3)**
2. Queue decisions for offline investigators: add a `decisionQueue: deviceId -> [decision]` map
   alongside `pendingQueue`; when `sendToDevice` returns false, enqueue. Flush on device register,
   exactly as `flushPending` does for supervisors. **(G2)**
3. New read `get:my:deliveries` — returns deliveries where `fromDeviceId === conn.deviceId`,
   **with `body` stripped** (manifest + status + decision only). Add to the investigator `reads` set
   in RBAC. Gives offline reconciliation without shipping the investigator their own PDFs back.
4. Update the `dtype` comment on `action:push` to include `"caseReview"`.
5. Keep `maxPayload: 64MB`. Add a soft guard in `action:push`: reject a body whose JSON length
   exceeds ~24 MB with a clear error, so an oversized push fails loudly rather than dying at the
   frame cap.

Remember: the node is **not** hot-reload — restart the Electron shell to pick this up. Dev node and
packaged node have separate state stores.

### Phase 2 — investigator: build + send (`VIPER`)
1. `case-detail-with-analytics.html` — refactor the tail of `generateCaseReportPDF` to take a third
   arg `opts = {}`. When `opts.returnPdf` is set, skip the `saveDAExport` / `doc.save` branch
   entirely and return `{success:true, base64, fileName}`; otherwise behave exactly as now. Also
   accept `opts.label` so the page header stamp reads `Supervisor Review` instead of `DA Report`
   (`addHeader()`, line ~3325). Zero change to the existing DA path.
2. New `openCaseReviewModal()` — a trimmed clone of `openExportCaseModal()` offering only
   `overview`, `reports`, `notes` (all checked), plus a free-text "Note to supervisor" field.
3. New `sendCaseForReview()` — mirrors `sendOpsPlanForApproval()`:
   set the `_daExportNonDiscoverableTags` / CSAM guards the same way `exportSelectedTabs()` does
   (defensive — these sections carry no evidence files, but the rule should not depend on that),
   call `generateCaseReportPDF(dataTabs, false, {returnPdf:true, label:'Supervisor Review'})`, then
   `SupervisorLink.openPushDialog({ mode:'caseReview', review:{ caseNumber, title, officer, note,
   sections, fileName, pdfBase64 } })`.
4. Entry point: a "Send to Supervisor for Review" button beside the existing
   **Export Case for DA** action.
5. `supervisor-link-ui.js` — add a `mode === 'caseReview'` branch to `openPushDialog` modelled on the
   `opsplan` branch (line 722): PDF tile, section list, note preview, and
   `getSelectedPushes()` returning a single
   `{ dtype:'caseReview', manifest:{title, caseNumber, officer, sections, note}, body:{fileName, pdfBase64} }`.
   `manifest.caseNumber` **must** be populated — Phase 1.1 and the Overview log depend on it.

### Phase 3 — investigator: receive the decision (`VIPER`)
1. `supervisor-link-ui.js` — add `REVIEW_KEY = 'viperSupervisorReviews'` with
   `reviewGet/reviewSave/reviewPendingCount/upsertReview`, mirroring the existing
   `CASE_INBOX_KEY` block (line 1110).
2. In the `api().onEvent` handler (line 1279) add `evt.kind === 'delivery:decision'`:
   ignore unless `dtype === 'caseReview'`; `upsertReview({deliveryId, caseNumber, decision, comments,
   by, title, at})`; `toast(...)`; `renderReviewBadge()`.
3. Reconcile on paint via the new `get:my:deliveries` so decisions made while offline appear.
4. Extend `getInboxCounts()` with `reviewPending` / `reviewTotal`, roll them into `totalPending`,
   and export `renderReviewInboxInto` from the `window.SupervisorLink` object (line 1374).
5. `index.html renderBellDropdown()` (line 7836) — add a **"Case Reviews"** section following the
   two existing ones exactly.
6. **Overview log** — on decision receipt also append to the case record
   (`currentCase.supervisorReviews[]`, persisted through the normal case save, same shape convention
   as `importedSupplements`). Add `renderSupervisorReviewPanel()` returning `''` when empty, rendered
   at the top of `renderOverviewTab()` (line 6352) next to `renderContributionsPanel()`. Shows
   decision, who, when, and the supervisor's correction notes verbatim.
   Note: the decision can arrive while the case-detail page is closed, so the write must happen in
   the always-loaded `supervisor-link-ui.js` against `localStorage.viperCases`, not inside the case
   page.

### Phase 4 — supervisor: receive and decide (`viper_supervisor_edition`)
1. `src/data/service.ts` — add `"caseReview"` to `DeliveryType`; add `readCaseReviews(which)`
   mirroring `readOpsPlans` (dedupe newest-pending per `caseNumber::sender`, strip `pdfBase64` from
   the cache); expose `getPendingCaseReviews` / `getResolvedCaseReviews` and a
   `decideCaseReview(id, decision, comments)` wrapper over the existing
   `action:delivery:decision`.
2. `src/types.ts` — `CaseReview` type.
3. `src/data/derive.ts` — `deriveCaseReviewFromDelivery(d)`. Verify the unit-wide aggregators are
   unaffected: they filter `d.dtype === "stats"` / `"caseStatus"` explicitly, so `caseReview`
   deliveries are already ignored. **Confirm, do not assume.**
4. `src/CaseReview.tsx` + `src/CaseReviewModal.tsx` — Pending / Resolved panels; modal with
   Open PDF, Approve, and Return (comments required, matching `OpsPlanModal`).
5. `src/App.tsx` — `"Case Review"` nav entry + icon; route; add a `caseReview` arm to the
   `delivery:new` notice text.
6. `src/Inbox.tsx` — add the `caseReview` entry to `TYPE_META` **and** make the lookup fall back to
   `{label: d.dtype, cls: ""}` so an unknown dtype degrades instead of crashing. **(G4)**
7. `src/Dashboard.tsx:440` — widen the OPS panel to "Pending Approvals": list OPS plans and case
   reviews together, each row routing to its own modal. Keep per-type labelling so a supervisor can
   see at a glance which is which.
8. `src/styles.css` — a `t-review` chip colour alongside `t-ops` / `t-stats` / `t-cases`.

## Verification

1. `npx tsc --noEmit` clean; `npm run build` clean (Supervisor Edition).
2. `node --check` on every edited VIPER `.js`; the HTML edits exercised by loading the page.
3. Existing regression suites must still pass unchanged:
   `scripts/task-share-check.mts` (35/35) and `scripts/icac-assign-check.mts` (13/13).
4. New `scripts/case-review-check.mts` in the style of `task-share-check.mts`: round-trip a
   `caseReview` push through the crypto + node logic, assert the delivery is stored, assert
   `get:deliveries` returns it, assert `action:delivery:decision` flips status and emits a
   `delivery:decision` carrying `caseNumber`, and assert the offline path queues and later flushes.
5. Confirm the aggregators ignore the new dtype: with a `caseReview` delivery in the inbox, stats /
   cases / workload / task counts must be **identical** to the values measured before it was added.
6. Manual E2E on one machine (dev node on 7071, VIPER on `feature/supervisor-link`):
   send a review → supervisor Dashboard + Case Review page + Inbox all show it → Return with
   comments → investigator bell shows it and the case Overview carries the logged entry →
   re-send → Approve → verify Resolved on both sides.
7. Offline test: close VIPER, decide on the supervisor side, reopen VIPER, confirm the decision
   still lands (exercises the Phase 1.2 queue and the Phase 3.3 reconcile).

## Out of band / housekeeping

- Supervisor Edition `master` is **ahead 1 and unpushed** (`0213a16`, the unit-wide aggregation fix).
  That fix is not yet released; shipping it plus this feature would be 0.1.4. Do not push or release
  without being asked.
- Release sequence, when it comes: bump → commit → push → **create and push the tag first** →
  `npm run release` → verify 4 assets incl. `latest.yml` → bump the site.
