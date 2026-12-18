"use client";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import {
  Brand,
  Button,
  Feedback,
  Field,
  PageHeading,
} from "../components/admin-ui";

const verticals = ["HAJJ", "UMRAH", "TOUR", "EDUCATION", "STANDALONE"];
const states = [
  "PENDING",
  "TRIAL",
  "ACTIVE",
  "GRACE",
  "EXPIRED",
  "SUSPENDED",
  "CLOSED",
];
type Company = {
  id: string;
  code: string;
  display_name: string;
  state: string;
  currency: string;
  timezone: string;
  date_format: string;
  fiscal_month: number;
};
function Settings({ company }: { company: Company | null }) {
  return (
    <>
      <Field label="Base currency">
        <input
          name="currency"
          maxLength={3}
          defaultValue={company?.currency ?? "USD"}
          required
        />
      </Field>
      <Field label="Timezone">
        <input
          name="timezone"
          defaultValue={company?.timezone ?? "Asia/Dhaka"}
          required
        />
      </Field>
      <Field label="Date format">
        <select
          name="dateFormat"
          defaultValue={company?.date_format ?? "DD-MM-YYYY"}
        >
          <option>DD-MM-YYYY</option>
          <option>YYYY-MM-DD</option>
          <option>MM-DD-YYYY</option>
        </select>
      </Field>
      <Field label="Fiscal year start month">
        <select name="fiscalMonth" defaultValue={company?.fiscal_month ?? 1}>
          {Array.from({ length: 12 }, (_, i) => (
            <option value={i + 1} key={i}>
              {new Intl.DateTimeFormat("en", {
                month: "long",
                timeZone: "UTC",
              }).format(new Date(Date.UTC(2026, i, 1)))}
            </option>
          ))}
        </select>
      </Field>
    </>
  );
}
export function RegistryView() {
  const [items, setItems] = useState<Company[]>([]),
    [more, setMore] = useState(false),
    [page, setPage] = useState(0),
    [query, setQuery] = useState(""),
    [status, setStatus] = useState("");
  const [filter, setFilter] = useState(""),
    [revision, setRevision] = useState(0),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<Company | boolean>(false),
    [saving, setSaving] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    const params = new URLSearchParams({
      page: String(page),
      q: filter,
      status,
    });
    fetch("/api/v1/auth/companies?" + params, {
      signal: abort.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        setItems(data.items);
        setMore(data.more);
      })
      .catch(() => {
        if (!abort.signal.aborted) {
          setItems([]);
          setMore(false);
          setError("Company registry is unavailable.");
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setBusy(false);
      });
    return () => abort.abort();
  }, [page, filter, status, revision]);
  function refresh() {
    setBusy(true);
    setError("");
    setRevision((value) => value + 1);
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    const form = new FormData(event.currentTarget);
    const body = {
      ...Object.fromEntries(form),
      ...(typeof editing === "object"
        ? { id: editing.id }
        : { verticals: form.getAll("verticals") }),
    };
    try {
      const result = await fetch("/api/v1/auth/companies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!result.ok) {
        const message =
          result.status === 400 || result.status === 409
            ? (await result.json()).message
            : "Unable to save this company.";
        throw new Error(
          typeof message === "string"
            ? message
            : "Unable to save this company.",
        );
      }
      setNotice(
        typeof editing === "object"
          ? "Configuration saved."
          : "Company registered as Pending onboarding.",
      );
      setEditing(false);
      setPage(0);
      refresh();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Unable to save this company.",
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="ns-shell ns-registry">
      <aside className="ns-sidebar">
        <div className="ns-sidebar-brand">
          <Brand />
        </div>
        <nav className="ns-nav-group">
          <Link href="/dashboard">Overview</Link>
          <Link href="/companies" aria-current="page">
            Companies
          </Link>
          <Link href="/security">Account security</Link>
        </nav>
      </aside>
      <div className="ns-main">
        <header className="ns-toolbar">
          <Link href="/dashboard">Platform overview</Link>
        </header>
        <main className="ns-workspace">
          <PageHeading
            parent="Platform"
            title="Companies"
            description="Register and configure companies before activation."
            action={
              <Button
                onClick={() => {
                  setEditing(true);
                  setError("");
                }}
              >
                Register company
              </Button>
            }
          />
          {notice && <Feedback>{notice}</Feedback>}
          {error && <Feedback error>{error}</Feedback>}
          {editing && (
            <section className="ns-card">
              <h2>
                {typeof editing === "object"
                  ? "Pending company configuration"
                  : "Company registration"}
              </h2>
              <form
                className="ns-registry-form"
                key={typeof editing === "object" ? editing.id : "new"}
                onSubmit={save}
              >
                {editing === true && (
                  <>
                    {(
                      [
                        ["code", "Company code", 20],
                        ["legal", "Legal name", 150],
                        ["name", "Display name", 120],
                        ["owner", "Owner name", 150],
                        ["phone", "Owner phone", 20],
                        ["email", "Owner email", 254],
                        ["address", "Billing address", 300],
                        ["adminEmail", "Initial administrator email", 254],
                        ["tradeLicense", "Trade licence number", 60],
                      ] as const
                    ).map(([name, label, length]) => (
                      <Field key={name} label={label}>
                        <input
                          required={name !== "tradeLicense"}
                          name={name}
                          maxLength={length}
                          type={
                            name === "email" || name === "adminEmail"
                              ? "email"
                              : "text"
                          }
                        />
                      </Field>
                    ))}
                    <Field label="Billing country code">
                      <input
                        name="country"
                        maxLength={2}
                        defaultValue="BD"
                        required
                      />
                    </Field>
                    <fieldset>
                      <legend>Requested business verticals</legend>
                      {verticals.map((value) => (
                        <label key={value}>
                          <input
                            name="verticals"
                            type="checkbox"
                            value={value}
                          />{" "}
                          {value}
                        </label>
                      ))}
                    </fieldset>
                  </>
                )}
                <Settings
                  company={typeof editing === "object" ? editing : null}
                />
                <div>
                  <Button disabled={saving}>
                    {saving ? "Saving..." : "Save company"}
                  </Button>{" "}
                  <Button
                    type="button"
                    className="ns-secondary"
                    disabled={saving}
                    onClick={() => setEditing(false)}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            </section>
          )}
          <section className="ns-card">
            <form
              className="ns-registry-filters"
              onSubmit={(event) => {
                event.preventDefault();
                setPage(0);
                setFilter(query);
                refresh();
              }}
            >
              <Field label="Search code or name">
                <input
                  type="search"
                  maxLength={120}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </Field>
              <Field label="Status">
                <select
                  value={status}
                  onChange={(event) => {
                    setStatus(event.target.value);
                    setPage(0);
                    refresh();
                  }}
                >
                  <option value="">All statuses</option>
                  {states.map((state) => (
                    <option value={state} key={state}>
                      {state === "PENDING" ? "Pending onboarding" : state}
                    </option>
                  ))}
                </select>
              </Field>
              <Button>Search</Button>
            </form>
            {busy ? (
              <Feedback>Loading companies...</Feedback>
            ) : (
              <div className="ns-table-wrap">
                <table className="ns-table">
                  <thead>
                    <tr>
                      <th>Code</th>
                      <th>Display name</th>
                      <th>Status</th>
                      <th>Currency</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((company) => (
                      <tr key={company.id}>
                        <th scope="row">{company.code}</th>
                        <td>{company.display_name}</td>
                        <td>
                          {company.state === "PENDING"
                            ? "Pending onboarding"
                            : company.state}
                        </td>
                        <td>{company.currency}</td>
                        <td>
                          {company.state === "PENDING" && (
                            <Button
                              className="ns-secondary"
                              onClick={() => setEditing(company)}
                            >
                              Configure
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                    {!items.length && (
                      <tr>
                        <td colSpan={5}>No matching companies.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
            <nav className="ns-pagination" aria-label="Company pages">
              <Button
                className="ns-secondary"
                disabled={busy || page === 0}
                onClick={() => {
                  setPage(page - 1);
                  refresh();
                }}
              >
                Previous
              </Button>
              <span>Page {page + 1}</span>
              <Button
                className="ns-secondary"
                disabled={busy || !more}
                onClick={() => {
                  setPage(page + 1);
                  refresh();
                }}
              >
                Next
              </Button>
            </nav>
          </section>
        </main>
      </div>
    </div>
  );
}
