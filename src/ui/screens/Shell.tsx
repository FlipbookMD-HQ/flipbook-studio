import { useEffect, type ReactNode } from "react";
import { Link, NavLink, useBlocker, useLocation } from "react-router-dom";
import type { ApiError } from "../../shared/api";
import { AccountMenu } from "./AccountMenu";

export interface NavItem {
  to: string;
  label: string;
  icon: "decks" | "themes" | "templates" | "blueprints" | "media" | "settings";
  match?: (pathname: string) => boolean;
}

export const NAV_ITEMS: NavItem[] = [
  { to: "/", label: "Decks", icon: "decks", match: (p: string) => p === "/" || p.startsWith("/decks") },
  { to: "/kits/themes", label: "Themes", icon: "themes" },
  { to: "/kits/templates", label: "Templates", icon: "templates" },
  { to: "/kits/blueprints", label: "Blueprints", icon: "blueprints" },
  { to: "/kits/media", label: "Media kits", icon: "media" },
  { to: "/settings", label: "Settings", icon: "settings" },
];

export function isNavActive(item: NavItem, pathname: string): boolean {
  return item.match ? item.match(pathname) : pathname.startsWith(item.to);
}

export function shouldBlockNavigation(
  dirty: boolean,
  currentPathname: string,
  nextPathname: string,
): boolean {
  if (nextPathname === "/login" || nextPathname === "/setup") return false;
  return dirty && currentPathname !== nextPathname;
}

function RailIcon({ kind }: { kind: NavItem["icon"] }) {
  switch (kind) {
    case "decks":
      return (
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.9">
          <rect x="3" y="5" width="18" height="14" rx="2.5" />
          <path d="M9 10l6 2-6 2v-4z" fill="currentColor" stroke="none" />
        </svg>
      );
    case "themes":
      return (
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.9">
          <circle cx="12" cy="12" r="8.5" />
          <circle cx="9.5" cy="9.5" r="1.2" fill="currentColor" stroke="none" />
          <circle cx="14.5" cy="9.5" r="1.2" fill="currentColor" stroke="none" />
          <circle cx="9" cy="14" r="1.2" fill="currentColor" stroke="none" />
          <path d="M14.5 13.5a2 2 0 0 0 2 2h1" strokeLinecap="round" />
        </svg>
      );
    case "templates":
      return (
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.9">
          <rect x="3.5" y="3.5" width="17" height="17" rx="2.5" />
          <path d="M3.5 9.5h17M9.5 9.5v11" />
        </svg>
      );
    case "blueprints":
      return (
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.9">
          <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
          <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
          <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
          <path d="M13.5 16.75h6.5M16.75 13.5v6.5" strokeLinecap="round" />
        </svg>
      );
    case "media":
      return (
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.9">
          <rect x="4" y="6" width="16" height="14" rx="2.5" />
          <path d="M8 6V4.5A1.5 1.5 0 0 1 9.5 3h5A1.5 1.5 0 0 1 16 4.5V6" />
          <path d="M4 11h16" />
        </svg>
      );
    case "settings":
      return (
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.9">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      );
  }
}

export function DirtyLeaveDialog({
  open,
  onStay,
  onLeave,
}: {
  open: boolean;
  onStay: () => void;
  onLeave: () => void;
}) {
  if (!open) return null;
  return (
    <div
      className="leave-prompt-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="leave-prompt-title"
    >
      <div className="leave-prompt-card">
        <h2 id="leave-prompt-title">Unsaved changes</h2>
        <p className="muted">You have unsaved changes on this page. Leave without saving?</p>
        <div className="actions">
          <button type="button" className="primary" onClick={onStay}>
            Stay
          </button>
          <button type="button" className="danger" onClick={onLeave}>
            Leave page
          </button>
        </div>
      </div>
    </div>
  );
}

function ShellDirtyGuard({ dirty }: { dirty: boolean }) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    shouldBlockNavigation(dirty, currentLocation.pathname, nextLocation.pathname),
  );

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  return (
    <DirtyLeaveDialog
      open={blocker.state === "blocked"}
      onStay={() => blocker.reset?.()}
      onLeave={() => blocker.proceed?.()}
    />
  );
}

export function Shell({
  children,
  crumb,
  actions,
  account,
  wide,
  hideRail,
  dirty,
}: {
  children: ReactNode;
  crumb?: ReactNode;
  actions?: ReactNode;
  /** Explicit header slot for the team user menu (US-34). */
  account?: ReactNode;
  /** Kept for backwards-compatibility with callers; Canva shell omits dev footer chrome. */
  status?: ReactNode;
  /** Use the full window width (editor screens). */
  wide?: boolean;
  /** Hide the primary workspace rail (used on /decks/ studio pages). */
  hideRail?: boolean;
  /** Optional dirty-route guard for screens delegating leave prompts to Shell. */
  dirty?: boolean;
}) {
  const { pathname } = useLocation();
  const topNav = NAV_ITEMS.filter((item) => item.icon !== "settings");
  const settingsNav = NAV_ITEMS.find((item) => item.icon === "settings")!;
  const resolvedAccount = account ?? <AccountMenu />;

  return (
    <div className="shell canva-shell">
      <header className="topbar">
        <div className="topbar-left">
          <Link to="/" className="brand" aria-label="Flipbook Studio home">
            <span className="brand-mark" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none">
                <path
                  d="M6.5 18V8.2C6.5 6.8 7.4 6 8.9 6H15.5"
                  stroke="currentColor"
                  strokeWidth="2.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path d="M6.5 12H12.2" stroke="currentColor" strokeWidth="2.7" strokeLinecap="round" />
                <path
                  d="M13.6 13.4L18.2 15.9L13.6 18.4Z"
                  fill="currentColor"
                  stroke="currentColor"
                  strokeWidth="1.2"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <span className="brand-wordmark">
              Flipbook <span>Studio</span>
            </span>
          </Link>
          {crumb ? (
            <span className="crumb" data-testid="shell-crumb">
              {crumb}
            </span>
          ) : null}
        </div>
        <div className="topbar-right">
          {actions ? (
            <div className="topbar-actions" data-testid="shell-actions">
              {actions}
            </div>
          ) : null}
          <div className="topbar-account" data-testid="account-slot">
            {resolvedAccount}
          </div>
        </div>
      </header>
      <div className={hideRail ? "canva-frame no-rail" : "canva-frame"}>
        {hideRail ? null : (
          <aside className="canva-rail" aria-label="Studio sidebar">
            <nav className="canva-rail-nav" aria-label="Primary navigation">
              {topNav.map((item) => {
                const active = isNavActive(item, pathname);
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.to === "/"}
                    aria-current={active ? "page" : undefined}
                    className={() => (active ? "rail-item active" : "rail-item")}
                  >
                    <span className="rail-icon" aria-hidden="true">
                      <RailIcon kind={item.icon} />
                    </span>
                    <span className="rail-label">{item.label}</span>
                  </NavLink>
                );
              })}
              <div className="rail-spacer" />
              {(() => {
                const active = isNavActive(settingsNav, pathname);
                return (
                  <NavLink
                    to={settingsNav.to}
                    aria-current={active ? "page" : undefined}
                    className={() => (active ? "rail-item active" : "rail-item")}
                  >
                    <span className="rail-icon" aria-hidden="true">
                      <RailIcon kind={settingsNav.icon} />
                    </span>
                    <span className="rail-label">{settingsNav.label}</span>
                  </NavLink>
                );
              })()}
            </nav>
          </aside>
        )}
        <main className={wide ? "content wide" : "content"}>{children}</main>
      </div>
      {dirty ? <ShellDirtyGuard dirty={dirty} /> : null}
    </div>
  );
}

/** Shows the API error: code, message, file path and any blueprint violations. */
export function ErrorNotice({ error, onDismiss }: { error: ApiError; onDismiss?: () => void }) {
  const violations = Array.isArray(error.details?.violations)
    ? (error.details.violations as (string | { source?: string; message: string })[])
    : [];
  return (
    <div className="error-notice" role="alert">
      <div className="error-head">
        <strong>{error.code}</strong>
        <span>{error.message}</span>
        {onDismiss ? (
          <button type="button" className="link" onClick={onDismiss}>
            Dismiss
          </button>
        ) : null}
      </div>
      {error.path ? <p className="error-path mono">{error.path}</p> : null}
      {error.code === "LLM_PROVIDER_MISSING" ? (
        // US-24: the task's provider was removed; there's no fallback, so the fix is in Settings.
        <p>
          <Link to="/settings#routing" data-testid="choose-model-link">
            Choose a model in Settings
          </Link>
        </p>
      ) : null}
      {violations.length ? (
        <ul className="violation-list">
          {violations.map((v, i) =>
            typeof v === "string" ? (
              <li key={i}>{v}</li>
            ) : (
              <li key={i}>
                {v.source ? (
                  <>
                    <code>{v.source}</code> —{" "}
                  </>
                ) : null}
                {v.message}
              </li>
            ),
          )}
        </ul>
      ) : null}
    </div>
  );
}
