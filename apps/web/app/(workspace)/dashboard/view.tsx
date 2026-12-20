import Link from "next/link";
import { PageHeading } from "../../components/admin-ui";
import type { SessionContext } from "../../components/workspace";

export function DashboardOverview({ context }: { context: SessionContext }) {
  const scope = context.realm === "platform" ? "Platform" : "Company";
  return (
    <>
      <PageHeading
        parent={scope}
        title={scope + " overview"}
        description={
          context.company
            ? "Company workspace for " + context.company + "."
            : "Platform administration workspace."
        }
      />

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
              Register a company for onboarding and review registered companies.
            </p>
            <Link className="ns-button ns-secondary" href="/companies">
              Open company registry
            </Link>
          </section>
        )}
        {context.realm === "platform" && context.role === "SUPER_ADMIN" && (
          <section className="ns-card">
            <h2>Catalog and plans</h2>
            <p>Configure modules, feature actions and subscription pricing.</p>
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
    </>
  );
}
