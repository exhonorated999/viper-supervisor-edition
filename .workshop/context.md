# Project V.I.P.E.R. — Supervisor Edition (+ Project Viper integration)

## What this is
Law-enforcement command-level oversight platform that **partially integrates** with the user's
existing **Project Viper** investigator app. "Partially integrate" = **share data over LAN**
(stats, case status, OPS plans, ICAC CyberTip assignments). NO case content/evidence/media ever
crosses the wire. **App runs LOCAL/offline** (Windows install or USB, all data local). **Distribution
+ updates = electron-updater + GitHub Releases** (mirrors VIPER; checked when online). No cloud data.

## Three repos (Windows, cmd.exe)
1. **Supervisor Edition** — `C:\Users\JUSTI\Workspace\viper_supervisor_edition`
   - Vite + React 18 + TS + Recharts. Dev port 3061 (APP_PORT). Branch: master.
     Remote **EXISTS**: `https://github.com/exhonorated999/viper-supervisor-edition.git`.
     Current shipped version **0.1.3** (tags v0.1.0–v0.1.3).
   - **DUAL-MODE**: plain web build (`npm run dev`) AND Electron desktop shell (`npm run desktop`).
     vite `base:"./"` so dist loads over file://. **GOAL: user works SOLELY via the NSIS installer now.**
   - **Electron desktop**: `electron/main.cjs` + `electron/preload.cjs` (CJS despite type:module).
     devDeps: electron@33, wait-on, cross-env, electron-builder. dep: electron-updater@6, ws@8.
   - **PACKAGED APP SELF-HOSTS THE LAN NODE (b5ce309)**: on launch (only when app.isPackaged) main spawns
     the node via `utilityProcess.fork`. Bundled dependency-free CJS sidecar by `scripts/build-lan-node.mjs`
     (esbuild → `lan-dist/server.cjs`). Shipped via electron-builder `extraResources` →
     resources/lan-node/server.cjs (OUTSIDE asar). State → `userData/lan-node/*` via env
     `LAN_NODE_KEY_FILE`/`LAN_TRUST_FILE`/`LAN_AUDIT_FILE`/`LAN_DELIVERIES_FILE`. In DEV the node comes from
     `npm run desktop`; startLanNode() no-ops when !isPackaged. Installed-app node has its OWN key →
     VIPER must Reset Pin once when switching from a dev node (TOFU).
   - **LAN URL fix (8ce550c)**: `src/lan/client.ts` `LAN_HOST = location.hostname || "127.0.0.1"` +
     `normalizeUrl()` (location.hostname is EMPTY over file://).
   - **PDF ingest fix (92e3c39)**: `src/polyfills/uint8-hex-base64.ts` + `src/icac/import/pdf-worker.ts`
     (pdfjs-dist v6 needs Uint8Array.toHex/fromBase64, absent in Electron 33 / Chromium 130).
   - **Packaging (electron-builder.yml)**: Windows `nsis` (oneClick:false, perMachine:false,
     allowToChangeInstallationDirectory:true — USB-installable) + `portable`. UNSIGNED
     (verifyUpdateCodeSignature:false). Artifact names space-free. **CRITICAL build quirk**: output under
     `C:\Users\JUSTI\Workspace` fails EPERM rename (OneDrive/EDR) — baked
     `-c.directories.output=C:/viper-build/release`. **Must close the running packaged .exe before
     repackaging.** Installers ~98MB.
   - **Auto-update (0d3c6a2)**: electron-updater lazy-loaded only when app.isPackaged. IPC
     app-version/update-check/download/install; preload `window.viperUpdate`; `src/update/bridge.ts` +
     `src/UpdatePanel.tsx` (Settings→General).
   - **Unit Task Board (0946355)** — `src/UnitTaskBoard.tsx` + `src/data/taskColors.ts` + `.tb-*`/`.cal-*`
     CSS. List + month-calendar of investigator-pushed tasks, placed ABOVE the workload/activity row in
     `Dashboard.tsx`. Dot colour = INVESTIGATOR (FNV-1a hash of normalised name, stable as people are
     added); priority/overdue ride other channels (text tag, red ring) so identity never reads as status.
     `RESERVED` regex keeps --red/--amber out of the palette. Read-only (no checkboxes — chain of custody).
     Renders `null` when nothing is shared; `getUpcomingTasks()` falls back to `[]`, never mock data.
2. **Project Viper (investigator)** — `C:\Users\JUSTI\Workspace\VIPER`
   - Electron, shipped **5.3.4**. origin=github.com/exhonorated999/project-viper. Classic scripts +
     Tailwind, localStorage. Work on branch **feature/supervisor-link**.
   - Module pattern: `modules/<name>/<name>-main.js`(+registerIpc) + `<name>-ui.js`. IPC via electronAPI.
     Identity localStorage: viper_customer_name/viper_agency/viperUserInfo. Cases: localStorage.viperCases;
     per-case timeline at `timelineEvents_<caseId>`.
   - **Supervisor Link module** (`modules/supervisor-link/*-main.js|-ui.js|-crypto.js`). PUSH
     (stats/caseStatus/opsPlan/tasks) + ICAC assignment RECEIVE. Receiver is OPT-OUT (on unless
     `viperSupervisorLinkEnabled==='false'`). `buildCaseDigest()` attaches a REDACTED metadata-only
     `activity` rollup per case — this is what makes mirrored cases CLICKABLE in Supervisor.
3. **Marketing site** — `C:\Users\JUSTI\Workspace\project-viper-site` (branch `main`, remote
   `exhonorated999/project-viper.git`, CNAME `project-viper.com`, GitHub Pages serves the repo verbatim).
   - `index.html` pins `VIPER_VERSION` (~2294) and `SUP_VERSION` (~2337) as FALLBACKS, plus
     `syncViperVersion()`/`syncSupervisorVersion()` which query `releases/latest` and retarget the button
     if newer — a missed manual bump degrades to "one release behind", not broken.
   - Per release bump BOTH the const AND the `data-*-version-meta` <p> strings (hero + download section).
   - Commit convention: `Site: Supervisor Edition download to 0.1.3` / `Site: V.I.P.E.R. download to 5.3.4`.
   - **NEVER `git add -A` here** — `_sanitize/` holds PRE-redaction case screenshots and would be published
     publicly. Now gitignored; stage files explicitly.

## RELEASE PROCEDURE (learned the hard way — follow exactly)
electron-builder fires **one create-release call per artifact target** (nsis + portable). With no
pre-existing git tag both race to create the release → HTTP 422 "Published releases must have a valid tag",
and partial winners leave DUPLICATE release records (this is the cause of the two v0.1.2 records).
1. Bump `package.json` version, commit, `git push origin master`.
2. **Create and push the `vX.Y.Z` tag FIRST**, so both publishers attach to an existing release.
3. `npm run release` (token from keyring, see below).
4. **Verify**: `releases/latest` must report tag=vX.Y.Z and **4 assets** — Setup.exe, Portable.exe,
   Setup.exe.blockmap, **latest.yml**. Without latest.yml electron-updater sees nothing.
5. Confirm `latest.yml`'s sha512/size match the PUBLISHED exe. electron-builder writes latest.yml as a
   late step; an aborted publish leaves a STALE latest.yml from an earlier `npm run dist` run describing
   different bytes. Repair surgically (hash the real exe, rewrite latest.yml, upload) rather than
   rebuilding — a rebuild produces new bytes and re-runs the race.
6. Bump the site (`SUP_VERSION` + meta strings), commit, push `main`, verify live.
- **GitHub token**: keyring service **`workshop`**, key `VIPER_GITHUB_TOKEN`. Fetch at runtime inside a
  `%TEMP%` .bat (`uv run --with keyring keyring get workshop VIPER_GITHUB_TOKEN`); never print/persist it.
- Outstanding cosmetic cleanup: duplicate `v0.1.2` release records (401462095 = blockmap-only stray,
  401462093 = the real one). Harmless now that 0.1.3 is latest.

## LAN model: PUSH (investigator-initiated). protocol v2 mutual-auth (P-256 ECDSA/ECDH, HKDF-SHA-256,
AES-256-GCM, RFC-7638 thumbprint deviceId, TOFU node pinning). Port 7071 (dual-stack + UDP discovery).
crypto byte-identical across lan-node/crypto.mjs · src/lan/crypto.ts · VIPER supervisor-link-crypto.js.
Verified 11/11; ICAC E2E 13/13 (scripts/icac-assign-check.mts); task-share 35/35 (scripts/task-share-check.mts).
Assignment loop: supervisor `action:icac:assign` → node `icac:assign:new` (or queues offline) →
investigator `action:icac:ack` → supervisor `icac:assign:ack`. RBAC: investigator cannot assign;
supervisor read-only on case content.
- **Delivery records use `dtype`, NOT `kind`** (values: stats, caseStatus, opsPlan).
- **`latestDigestPerSender` keys on the DISPLAY NAME, not `fromDeviceId`** (derive.ts). A deviceId is
  per-install: a reinstall arrives as a new sender while the old digest never expires, permanently
  DOUBLING that person's calendar. Name collisions are rarer and immediately visible.
- Two separate node state stores: dev = repo `lan-node/*`; packaged =
  `C:\Users\JUSTI\AppData\Roaming\viper-supervisor-edition\lan-node\*`. The Electron DEV shell shares
  userData with the packaged app (same product name), so it inherits its localStorage and device identity.

## ICAC module (`src/icac/*`) — 7 phases + IDS tray. 100% LOCAL; only `assign.ts` touches LAN.
- Storage behind adapter seam (FsAccess / IndexedDB), StoredDoc = IcacIndex | VaultEnvelope.
- Ingest: `ingestFiles(File[])` → readZip (jszip) → extractPdfText (pdf.js worker + polyfill) →
  parseDocument → addTips. Phase 6 Export (CSV/XLSX/JSON/PDF). Phase 7 Security: PBKDF2(210k)→AES-256-GCM
  vault, idb audit log, RBAC.
- **IDS tray (8469e78)**: `src/icac/ids/*` — embedded `<webview partition="persist:ids">` (Electron only);
  autofill creds (PLAIN localStorage `viper.supervisor.icac.ids`); main.cjs will-download →
  userData/ids-staging + `_index.json` → batch ingest. Web build degrades to "Open IDS in browser".

## Prototype caveats
- TOFU pinning, raw ws:// (app-layer ECDH+pinning). Keys in localStorage/userData JSON. OPS plan PDF
  one-page. IDS creds unencrypted (by choice). Installers unsigned (SmartScreen warns; update signature
  verify off).

## Conventions / safety
- **cmd.exe has NO heredoc** — use `git commit -F <file>`.
- **`%VAR%` expands at line-parse time** — chained `set A=..&& set B=%A%\x` silently uses the OLD value.
  Use literal absolute paths.
- **`& echo %ERRORLEVEL%` is meaningless** — use `(cmd && echo OK || echo FAIL)`.
- **PTY mangles wide output** — redirect to `%TEMP%\x.txt` then read with the editor's `view`, not `type`.
- Prefer graceful `taskkill /pid <main>` (WM_CLOSE) over `/F /t` for the packaged app — a force-kill loses
  unflushed localStorage (device key, trust pins, IDS creds).
- `node --check` for JS syntax. LAN node is NOT hot-reload (restart). Vite dev + Electron renderer
  hot-reload; main/preload need an electron restart.
- Gitignored: lan-node audit/keys/trust, dist-electron, release, lan-dist, scripts/_*.txt; site `_sanitize/`.
- VIPER work on feature/supervisor-link. **Never push any repo without asking.** Don't read/print secrets.
- Don't create .md/README files proactively.
