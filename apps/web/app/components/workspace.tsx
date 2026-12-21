"use client";
import Link from "next/link";
import Image from "next/image";
import { useEffect, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { companyPageHref, visibleCompanyMenu } from "./company-menu";
import { ConfirmDialog, Feedback, WorkspaceLink } from "./admin-ui";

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
  operations?: boolean;
  operationAreas?: string[];
  erpMenuPreview?: boolean;
  crmAreas?: string[];
};
export function WorkspaceShell({
  context,
  children,
}: {
  context: SessionContext;
  children: ReactNode;
}) {
  const scope = context.realm === "platform" ? "Platform" : "Company";
  const pathname = usePathname();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function logout() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/v1/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error();
      window.location.replace("/login");
    } catch {
      setError("Could not sign out. Try again.");
      setBusy(false);
    }
  }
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
  useEffect(() => {
    document.getElementById("overview")?.scrollTo({ top: 0 });
  }, [pathname]);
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
  const links = [
    {
      group: "Workspace",
      label: context.realm === "company" ? "Dashboard" : "Overview",
      href: "/dashboard",
      icon: "▦",
    },
    ...(context.realm === "platform" && context.role === "SUPER_ADMIN"
      ? [
          {
            group: "Platform",
            label: "Companies",
            href: "/companies",
            icon: "▤",
          },
          {
            group: "Platform",
            label: "Catalog and plans",
            href: "/catalog",
            icon: "▧",
          },
          {
            group: "Platform",
            label: "Company licenses",
            href: "/licenses",
            icon: "◇",
          },
          {
            group: "Platform",
            label: "Subscription billing",
            href: "/billing",
            icon: "▤",
          },
          {
            group: "Platform",
            label: "Initial company administrator",
            href: "/initial-admin",
            icon: "⊕",
          },
          {
            group: "Platform",
            label: "Company user seats",
            href: "/team",
            icon: "◉",
          },
        ]
      : []),
    {
      group: "Account",
      label: "Account security",
      href: "/security",
      icon: "◇",
    },
  ];
  const menu = visibleCompanyMenu(context);
  const company = context.realm === "company";
  const groups = company
    ? ["Workspace"]
    : [...new Set(links.map((link) => link.group))];
  const matches = [
    ...links,
    ...menu.flatMap((group) =>
      group.pages.map((item) => ({
        label: item.label,
        href: companyPageHref(item),
        icon: item.label.slice(0, 1),
      })),
    ),
    ...(context.licenseSummary
      ? [{ label: "License details", href: "/license-details", icon: "L" }]
      : []),
  ].filter((link) =>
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
        <Link
          className="ns-sidebar-brand"
          href="/dashboard"
          onClick={() => setDrawer(false)}
        >
          <Image
            src="/nexsuite-logo.png"
            alt="NexSuite"
            width={2020}
            height={768}
            sizes="180px"
          />
        </Link>
        <nav aria-label="Workspace navigation">
          {groups.map((group) => (
            <div key={group} className="ns-nav-group">
              {!company && <p>{group}</p>}
              {links
                .filter((item) => item.group === group)
                .map((item) => (
                  <div
                    key={item.href}
                    className={item.href === pathname ? "ns-current" : ""}
                  >
                    <WorkspaceLink
                      item={item}
                      current={item.href === pathname}
                      onClick={() => setDrawer(false)}
                    />
                  </div>
                ))}
            </div>
          ))}
          {menu.map(({ label, pages }) => {
            const active = pages.some(
              (item) => companyPageHref(item) === pathname,
            );
            return (
              <details
                key={label}
                className={"ns-erp-group" + (active ? " ns-erp-active" : "")}
                open={active || undefined}
              >
                <summary title={label} aria-label={label}>
                  <span className="ns-erp-initial" aria-hidden>
                    {label[0]}
                  </span>
                  <span className="ns-nav-label">{label}</span>
                  <span className="ns-erp-chevron" aria-hidden>
                    ?
                  </span>
                </summary>
                <ul>
                  {pages.map((item) => {
                    const href = companyPageHref(item);
                    return (
                      <li
                        key={item.slug}
                        className={href === pathname ? "ns-current" : undefined}
                      >
                        <WorkspaceLink
                          item={{
                            label: item.label,
                            href,
                            icon: item.label.slice(0, 1),
                          }}
                          current={href === pathname}
                          onClick={() => setDrawer(false)}
                        />
                      </li>
                    );
                  })}
                </ul>
              </details>
            );
          })}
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
            <details key={pathname} className="ns-profile">
              <summary aria-label="Profile menu">
                <span className="ns-avatar" aria-hidden>
                  {context.realm === "platform" ? "P" : "C"}
                </span>
                <span className="ns-profile-label">{role}</span>
                <span aria-hidden>⌄</span>
              </summary>
              <div className="ns-popover">
                <Link href="/security">Account security</Link>
                {context.licenseSummary && (
                  <Link href="/license-details">License details</Link>
                )}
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
          {error && <Feedback error>{error}</Feedback>}
          {children}
        </main>
      </div>
    </div>
  );
}
