import { useEffect, useState } from "react";
import Dashboard from "./Dashboard";
import Inbox from "./Inbox";
import Settings from "./Settings";
import Cases from "./Cases";
import KitCompliance from "./KitCompliance";
import Investigators from "./Investigators";
import OpsPlans from "./OpsPlans";
import CaseReview from "./CaseReview";
import Reports from "./Reports";
import Icac from "./icac/Icac";
import { isIcacEnabled, onIcacConfigChange } from "./icac/config";
import { dataService } from "./data/service";
import { isRegistered } from "./data/registration";
import RegistrationModal from "./RegistrationModal";
import BugReportModal from "./BugReportModal";
import type { ConnState } from "./lan/client";
import {
  IconDashboard,
  IconCases,
  IconInvestigators,
  IconAssignments,
  IconOps,
  IconReports,
  IconSettings,
  IconCheckShield,
  IconIcac,
  IconBug,
} from "./icons";

const IconInbox = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M22 12h-6l-2 3h-4l-2-3H2" />
    <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
  </svg>
);

// Clipboard-with-check: an investigator's package handed up for a decision.
const IconCaseReview = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <rect x="8" y="2" width="8" height="4" rx="1" />
    <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
    <path d="M9 13l2 2 4-4" />
  </svg>
);

// Test tube with a level line: a kit held in the lab chain of custody.
const IconKit = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M9 2h6" />
    <path d="M10 2v13a2 2 0 0 0 4 0V2" />
    <path d="M10 11h4" />
  </svg>
);

type NavKey =
  | "Dashboard"
  | "Cases"
  | "Kit Compliance"
  | "Assignments"
  | "OPS Plans"
  | "Case Review"
  | "Inbox"
  | "Investigators"
  | "Reports"
  | "ICAC"
  | "Settings";

const NAV: { key: NavKey; icon: JSX.Element; optional?: boolean }[] = [
  { key: "Dashboard", icon: <IconDashboard /> },
  { key: "Cases", icon: <IconCases /> },
  { key: "Kit Compliance", icon: <IconKit /> },
  { key: "Investigators", icon: <IconInvestigators /> },
  { key: "Assignments", icon: <IconAssignments /> },
  { key: "OPS Plans", icon: <IconOps /> },
  { key: "Case Review", icon: <IconCaseReview /> },
  { key: "Inbox", icon: <IconInbox /> },
  { key: "Reports", icon: <IconReports /> },
  { key: "ICAC", icon: <IconIcac />, optional: true },
  { key: "Settings", icon: <IconSettings /> },
  // Audit Log & Alerts Log live as tabs inside Settings
];

export default function App() {
  const [active, setActive] = useState<NavKey>("Dashboard");
  const [conn, setConn] = useState<ConnState>("idle");
  const [lastSync, setLastSync] = useState<number | null>(null);
  const [queued, setQueued] = useState(0);
  const [unread, setUnread] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [icacEnabled, setIcacOn] = useState(isIcacEnabled());
  // Registration (first-run) + bug report modals.
  const [showRegister, setShowRegister] = useState<boolean>(() => !isRegistered());
  const [firstRun, setFirstRun] = useState<boolean>(() => !isRegistered());
  const [showBug, setShowBug] = useState(false);

  // React to the ICAC Optional-Module toggle from Settings.
  useEffect(() => onIcacConfigChange(() => setIcacOn(isIcacEnabled())), []);
  // If ICAC is turned off while viewing it, fall back to the Dashboard.
  useEffect(() => {
    if (!icacEnabled && active === "ICAC") setActive("Dashboard");
  }, [icacEnabled, active]);

  const navItems = NAV.filter((i) => !i.optional || (i.key === "ICAC" && icacEnabled));

  useEffect(() => {
    dataService.start();
    const off = dataService.lan.onState((s, info) => {
      setConn(s);
      setLastSync(info.lastSync);
      setQueued(info.queued);
    });
    // Initial unread count from the node inbox.
    dataService
      .getDeliveries()
      .then((d) => setUnread(d.filter((x) => x.status === "unread").length))
      .catch(() => {});
    // Live: incoming delivery → notification + unread bump.
    const offEvent = dataService.lan.onEvent((e) => {
      if (e.kind === "delivery:new") {
        setUnread((n) => n + 1);
        const d = e.payload || {};
        const what =
          d.dtype === "opsPlan"
            ? "OPS plan for approval"
            : d.dtype === "stats"
            ? "stats snapshot"
            : d.dtype === "caseReview"
            ? "case package for review"
            : "case-status digest";
        setNotice(`Incoming ${what} from ${d.from || "an investigator"}`);
        setTimeout(() => setNotice(null), 6000);
      }
    });
    return () => {
      off();
      offEvent();
    };
  }, []);

  // Viewing the inbox clears the unread badge.
  useEffect(() => {
    if (active === "Inbox") setUnread(0);
  }, [active]);

  // Cross-screen navigation without threading a callback through every panel.
  // The Dashboard's "View All …" buttons use this; they were dead links
  // before, which reads as a broken build rather than an unfinished one.
  useEffect(() => {
    const onNav = (e: Event) => {
      const key = (e as CustomEvent).detail as NavKey;
      if (NAV.some((n) => n.key === key)) setActive(key);
    };
    window.addEventListener("viper:navigate", onNav);
    return () => window.removeEventListener("viper:navigate", onNav);
  }, []);

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
              <path d="M3 5l9 15 9-15" />
              <path d="M7 5l5 8 5-8" />
            </svg>
          </div>
          <div className="brand-text">
            <div className="brand-title">V.I.P.E.R.</div>
            <div className="brand-sub">Supervisor Edition</div>
          </div>
        </div>

        <nav className="nav">
          {navItems.map((item) => (
            <button
              key={item.key}
              className={`nav-item${active === item.key ? " active" : ""}`}
              onClick={() => setActive(item.key)}
            >
              {item.icon}
              <span>{item.key}</span>
              {item.key === "Inbox" && unread > 0 && (
                <span className="nav-badge">{unread > 99 ? "99+" : unread}</span>
              )}
            </button>
          ))}
        </nav>

        <LanStatus conn={conn} lastSync={lastSync} queued={queued} />

        <button className="sidebar-bug" onClick={() => setShowBug(true)} title="Report a bug to Intellect">
          <IconBug size={16} />
          <span>Report a Bug</span>
        </button>
      </aside>

      <main className="main">
        {active === "Dashboard" ? (
          <Dashboard />
        ) : active === "Inbox" ? (
          <Inbox />
        ) : active === "Settings" ? (
          <Settings />
        ) : active === "Cases" ? (
          <Cases />
        ) : active === "Kit Compliance" ? (
          <KitCompliance />
        ) : active === "Investigators" ? (
          <Investigators />
        ) : active === "OPS Plans" ? (
          <OpsPlans />
        ) : active === "Case Review" ? (
          <CaseReview />
        ) : active === "Reports" ? (
          <Reports />
        ) : active === "ICAC" ? (
          <Icac />
        ) : (
          <Placeholder name={active} />
        )}
      </main>

      {notice && (
        <div className="delivery-notice" onClick={() => setActive("Inbox")}>
          <span className="dn-dot" />
          <div>
            <div className="dn-title">Incoming Delivery</div>
            <div className="dn-sub">{notice}</div>
          </div>
          <span className="dn-cta">View →</span>
        </div>
      )}

      {showRegister && (
        <RegistrationModal
          firstRun={firstRun}
          onClose={() => setShowRegister(false)}
          onRegistered={() => { setShowRegister(false); setFirstRun(false); }}
        />
      )}

      {showBug && (
        <BugReportModal
          onClose={() => setShowBug(false)}
          onNeedRegister={() => { setShowBug(false); setFirstRun(false); setShowRegister(true); }}
        />
      )}
    </div>
  );
}

const CONN_META: Record<ConnState, { label: string; cls: string; pulse: boolean }> = {
  idle: { label: "Idle", cls: "", pulse: false },
  connecting: { label: "Connecting…", cls: "amber", pulse: true },
  handshaking: { label: "Handshake (P-256 mutual auth)…", cls: "amber", pulse: true },
  connected: { label: "Secure · Connected", cls: "good", pulse: true },
  offline: { label: "Offline · Reconnecting", cls: "red", pulse: false },
  untrusted: { label: "Untrusted · Check Settings", cls: "red", pulse: false },
};

function LanStatus({
  conn,
  lastSync,
  queued,
}: {
  conn: ConnState;
  lastSync: number | null;
  queued: number;
}) {
  const m = CONN_META[conn];
  const dotColor =
    conn === "connected"
      ? "var(--green)"
      : conn === "offline" || conn === "untrusted"
      ? "var(--red)"
      : conn === "idle"
      ? "var(--text-faint)"
      : "var(--amber)";
  return (
    <div className="lan-status">
      <div className="lan-row">
        <span
          className={`dot${m.pulse ? " pulse" : ""}`}
          style={{ background: dotColor, boxShadow: `0 0 8px ${dotColor}` }}
        />
        <span className="lan-title">LAN Connection</span>
      </div>
      <div className="lan-row">
        <IconCheckShield
          size={14}
          style={{ color: conn === "connected" ? "var(--green)" : "var(--text-dim)" }}
        />
        <span style={{ color: conn === "connected" ? "var(--green)" : conn === "offline" || conn === "untrusted" ? "var(--red)" : "var(--amber)" }}>
          {m.label}
        </span>
      </div>
      <div className="lan-row">
        <span className="lan-sub">
          Last Sync:{" "}
          {lastSync ? new Date(lastSync).toLocaleTimeString() : "—"}
        </span>
      </div>
      {queued > 0 && (
        <div className="lan-row">
          <span className="lan-sub" style={{ color: "var(--amber)" }}>
            {queued} action{queued > 1 ? "s" : ""} queued (offline)
          </span>
        </div>
      )}
    </div>
  );
}

function Placeholder({ name }: { name: string }) {
  return (
    <>
      <div className="topbar">
        <div>
          <h1 className="page-title">{name}</h1>
          <div className="page-sub">Module scaffold — prototype focuses on the Supervisor Dashboard.</div>
        </div>
      </div>
      <div className="panel" style={{ minHeight: 320, display: "grid", placeItems: "center", color: "var(--text-dim)" }}>
        <div style={{ textAlign: "center" }}>
          <div style={{ fontSize: 16, color: "#fff", marginBottom: 6 }}>{name}</div>
          <div>This screen is part of the full Supervisor Edition build.</div>
          <div style={{ fontSize: 12, marginTop: 8 }}>The Dashboard is the implemented reference screen.</div>
        </div>
      </div>
    </>
  );
}
