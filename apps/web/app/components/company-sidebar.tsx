import Link from "next/link";
import { companyPageHref, type visibleCompanyMenu } from "./company-menu";

const sections = [
  {
    title: "Business",
    groups: [
      "Customers & Sales",
      "Hajj Management",
      "Umrah Management",
      "Tours & Travel",
      "Student Consultancy",
    ],
  },
  {
    title: "Operations",
    groups: [
      "Service Operations",
      "Agents & Suppliers",
      "Finance & Accounts",
      "Communications",
    ],
  },
  {
    title: "Management",
    groups: ["HR & Payroll", "Reports", "Settings & Administration"],
  },
];

const icons: Readonly<Record<string, string>> = {
  Dashboard: "M3 3h18v18H3zM3 9h18M3 15h18M9 3v18M15 3v18",
  "Customers & Sales":
    "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M16 4a4 4 0 0 1 0 8M22 21v-2a4 4 0 0 0-3-4M13 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
  "Hajj Management":
    "m3 7 9-4 9 4v11l-9 4-9-4ZM3 7l9 4 9-4M12 11v11M3 11l9 4 9-4",
  "Umrah Management":
    "M3 21h18M5 21v-4a7 7 0 0 1 4-6l3-3 3 3a7 7 0 0 1 4 6v4M5 17h14M12 3v5",
  "Tours & Travel": "m22 2-7 20-4-9-9-4 20-7ZM11 13 22 2",
  "Student Consultancy":
    "m2 9 10-5 10 5-10 5-10-5Zm4 2v6c3 3 9 3 12 0v-6m4-2v7",
  "Service Operations": "M4 7h16v14H4zM9 7V3h6v4M4 12h16M10 12v3h4v-3",
  "Agents & Suppliers":
    "M2 6h4l3 3M22 6h-4l-5 4-2 2a2 2 0 0 1-3-3l3-3h4M3 13l6 6a2 2 0 0 0 3 0l5-5M21 13l-4 1-5-4M2 6v7h3m17-7v7h-3",
  "Finance & Accounts":
    "M4 6a8 3 0 1 0 16 0 8 3 0 0 0-16 0Zm0 0v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0",
  Communications: "M21 11a8 8 0 0 1-8 8H8l-5 3 2-6a8 8 0 1 1 16-5Z",
  "HR & Payroll":
    "M3 21v-3a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v3M21 21v-3a4 4 0 0 0-3-4M13 6a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM17 3a3 3 0 0 1 0 6",
  Reports: "M3 21h18M5 21v-7h3v7M11 21V9h3v12M17 21V4h3v17",
  "Settings & Administration":
    "M9 3h6l1 3 3 1 2 4-2 3v3l-4 3-3-1-3 1-4-3v-3l-2-3 2-4 3-1 1-3ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
};

function NavIcon({ label }: { label: string }) {
  return (
    <svg
      className="ns-erp-icon"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={icons[label]} />
    </svg>
  );
}

export function CompanySidebar({
  groups,
  pathname,
  onNavigate,
  onSectionOpen,
}: {
  groups: ReturnType<typeof visibleCompanyMenu>;
  pathname: string;
  onNavigate: () => void;
  onSectionOpen: () => void;
}) {
  return (
    <>
      <div className="ns-nav-group ns-erp-workspace">
        <p>Workspace</p>
        <div className={pathname === "/dashboard" ? "ns-current" : undefined}>
          <Link
            href="/dashboard"
            title="Dashboard"
            aria-label="Dashboard"
            aria-current={pathname === "/dashboard" ? "page" : undefined}
            onClick={onNavigate}
          >
            <NavIcon label="Dashboard" />
            <span className="ns-nav-label">Dashboard</span>
          </Link>
        </div>
      </div>
      {sections.map(({ title, groups: labels }) => {
        const entries = groups.filter(({ label }) => labels.includes(label));
        if (!entries.length) return null;
        return (
          <div className="ns-nav-group ns-erp-section" key={title}>
            <p>{title}</p>
            {entries.map(({ label, pages }) => {
              const active = pages.some(
                (item) => companyPageHref(item) === pathname,
              );
              return (
                <details
                  key={label}
                  name="company-erp-navigation"
                  className={"ns-erp-group" + (active ? " ns-erp-active" : "")}
                  open={active}
                >
                  <summary
                    title={label}
                    aria-label={label}
                    onClick={onSectionOpen}
                  >
                    <NavIcon label={label} />
                    <span className="ns-nav-label">{label}</span>
                    <svg
                      className="ns-erp-chevron"
                      width="14"
                      height="14"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="m6 3 5 5-5 5" />
                    </svg>
                  </summary>
                  <ul>
                    {pages.map((item) => {
                      const href = companyPageHref(item);
                      return (
                        <li
                          key={item.slug}
                          className={
                            href === pathname ? "ns-current" : undefined
                          }
                        >
                          <Link
                            href={href}
                            aria-current={
                              href === pathname ? "page" : undefined
                            }
                            onClick={onNavigate}
                          >
                            {item.label}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </details>
              );
            })}
          </div>
        );
      })}
    </>
  );
}
