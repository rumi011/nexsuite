"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Brand,
  ConfirmDialog,
  Feedback,
  PageHeading,
  WorkspaceLink,
  workspaceLinks,
} from "./admin-ui";

export type SessionContext = {
  realm: string;
  company: string | null;
  role: string | null;
  license?: {
    state: string;
    endsAt?: string | null;
    nextStart?: string | null;
    graceEndsAt?: string | null;
  };
  licenseSummary?: boolean;
};
function WorkspaceShell({
  context,
  scope,
  busy,
  error,
  logout,
}: {
  context: SessionContext;
  scope: string;
  busy: boolean;
  error: string;
  logout: () => void;
}) {
  const [collapsed, setCollapsed] = useState(false),
    [drawer, setDrawer] = useState(false),
    [query, setQuery] = useState(""),
    [searching, setSearching] = useState(false);
  const router = useRouter();
  const { endsAt, nextStart, graceEndsAt } = context.license ?? {};
  useEffect(() => {
    if (context.realm !== "company") return;
    const refresh = () => router.refresh();
    const events = new EventSource("/api/v1/auth/license-events");
    events.addEventListener("license-refresh", refresh);
    window.addEventListener("focus", refresh);
    const now = Date.now();
    const boundary = Math.min(
      ...[endsAt, nextStart, graceEndsAt]
        .map((value) => (value ? Date.parse(value) : Infinity))
        .filter((instant) => instant > now),
    );
    const timeout = Number.isFinite(boundary)
      ? window.setTimeout(
          refresh,
          Math.min(boundary - now + 250, 2_147_483_647),
        )
      : undefined;
    return () => {
      events.close();
      window.removeEventListener("focus", refresh);
      if (timeout !== undefined) window.clearTimeout(timeout);
    };
  }, [context.realm, endsAt, nextStart, graceEndsAt, router]);
  const role =
    context.role === "SUPER_ADMIN"
      ? "Super Admin"
      : context.role === "ADMIN"
        ? context.realm === "platform"
          ? "Platform Admin"
          : "Company Admin"
        : context.realm === "company"
          ? "Company User"
          : "Platform User";
  const links = context.licenseSummary
    ? [
        ...workspaceLinks,
        {
          group: "Company",
          label: "License details",
          href: "/license-details",
          icon: "◇",
        },
      ]
    : workspaceLinks;
  const matches = links.filter((link) =>
    link.label.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <div
      onKeyDown={(event) => {
        if (event.key === "Escape" && drawer) {
          setDrawer(false);
          document
            .querySelector<HTMLButtonElement>(".ns-mobile-toggle")
            ?.focus();
        }
      }}
      className={
        "ns-shell" +
        (collapsed ? " ns-collapsed" : "") +
        (drawer ? " ns-drawer-open" : "")
      }
    >
      <a className="ns-skip" href="#overview">
        Skip to workspace
      </a>
      {drawer && (
        <button
          type="button"
          className="ns-backdrop"
          aria-label="Close navigation"
          onClick={() => setDrawer(false)}
        />
      )}
      <aside className="ns-sidebar" id="workspace-navigation">
        <div className="ns-sidebar-brand">
          <Brand />
        </div>
        <nav aria-label="Workspace navigation">
          {links.map((item) => (
            <div key={item.href} className="ns-nav-group">
              <p>{item.group}</p>
              <div className={item.href === "#overview" ? "ns-current" : ""}>
                <WorkspaceLink item={item} onClick={() => setDrawer(false)} />
              </div>
            </div>
          ))}
        </nav>
        <div className="ns-sidebar-bottom">
          <span aria-hidden className="ns-dot" />
          <span className="ns-nav-label">{scope}</span>
        </div>
      </aside>
      <div className="ns-main">
        <header className="ns-toolbar">
          <div className="ns-toolbar-left">
            <button
              type="button"
              className="ns-toggle ns-desktop-toggle"
              aria-expanded={!collapsed}
              aria-controls="workspace-navigation"
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              onClick={() => setCollapsed(!collapsed)}
            >
              ☰
            </button>
            <button
              type="button"
              className="ns-toggle ns-mobile-toggle"
              aria-controls="workspace-navigation"
              aria-expanded={drawer}
              aria-label={drawer ? "Close navigation" : "Open navigation"}
              onClick={() => setDrawer(!drawer)}
            >
              ☰
            </button>
            <span>{scope}</span>
          </div>
          <div className="ns-toolbar-actions">
            <div
              className="ns-search"
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget))
                  setSearching(false);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") setSearching(false);
              }}
            >
              <input
                value={query}
                type="search"
                aria-label="Find a page"
                placeholder="Find a page"
                onFocus={() => setSearching(true)}
                onChange={(event) => setQuery(event.target.value)}
              />
              {searching && (
                <nav className="ns-popover" aria-label="Matching pages">
                  {matches.map((item) => (
                    <WorkspaceLink
                      key={item.href}
                      item={item}
                      onClick={() => {
                        setQuery("");
                        setSearching(false);
                      }}
                    />
                  ))}
                  {matches.length === 0 && <p>No matching pages.</p>}
                </nav>
              )}
            </div>
            <details className="ns-profile">
              <summary aria-label="Profile menu">
                <span className="ns-avatar" aria-hidden>
                  {context.realm === "platform" ? "P" : "C"}
                </span>
                <span className="ns-profile-label">{role}</span>
                <span aria-hidden>⌄</span>
              </summary>
              <div className="ns-popover">
                <Link href="/security">Account security</Link>
                {busy ? (
                  <Feedback>Signing out…</Feedback>
                ) : (
                  <ConfirmDialog title="Sign out" onConfirm={logout}>
                    End your current NexSuite session?
                  </ConfirmDialog>
                )}
              </div>
            </details>
          </div>
        </header>
        <main id="overview" tabIndex={-1} className="ns-workspace">
          <PageHeading
            parent={scope}
            title={scope + " overview"}
            description={
              context.company
                ? "Company workspace for " + context.company + "."
                : "Platform administration workspace."
            }
          />
          {error && <Feedback error>{error}</Feedback>}
          {context.license && (
            <section className="ns-card" aria-label="License status">
              <h2>License status</h2>
              <p>{context.license.state}</p>
            </section>
          )}
          <div className="ns-grid">
            {context.realm === "platform" && context.role === "SUPER_ADMIN" && (
              <section className="ns-card">
                <h2>Companies</h2>
                <p>
                  Register a company for onboarding and review registered
                  companies.
                </p>
                <Link className="ns-button ns-secondary" href="/companies">
                  Open company registry
                </Link>
              </section>
            )}
            {context.realm === "platform" && context.role === "SUPER_ADMIN" && (
              <section className="ns-card">
                <h2>Catalog and plans</h2>
                <p>
                  Configure modules, feature actions and subscription pricing.
                </p>
                <Link href="/catalog" className="ns-button ns-secondary">
                  Open catalog and plans
                </Link>
                <Link href="/licenses" className="ns-button ns-secondary">
                  Manage company licenses
                </Link>
                <Link href="/billing" className="ns-button ns-secondary">
                  Subscription billing
                </Link>
                <Link href="/initial-admin" className="ns-button ns-secondary">
                  Initial company administrator
                </Link>
                <Link href="/team" className="ns-button ns-secondary">
                  Company user seats
                </Link>
              </section>
            )}
            {context.realm === "company" && context.role === "ADMIN" && (
              <section className="ns-card">
                <h2>Company users</h2>
                <Link href="/team" className="ns-button ns-secondary">
                  Manage company users
                </Link>
              </section>
            )}
            <section className="ns-card ns-security-card">
              <span className="ns-feature-icon" aria-hidden>
                ◇
              </span>
              <h2>Account security</h2>
              <p>Manage your password and recovery options.</p>
              <Link className="ns-button ns-secondary" href="/security">
                Open account security
              </Link>
            </section>
          </div>
        </main>
      </div>
    </div>
  );
}
type Props = Omit<Parameters<typeof WorkspaceShell>[0], "scope">;
export function PlatformLayout(props: Props) {
  return <WorkspaceShell {...props} scope="Platform" />;
}
export function CompanyLayout(props: Props) {
  return <WorkspaceShell {...props} scope="Company" />;
}
