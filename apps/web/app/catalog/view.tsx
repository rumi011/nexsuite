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

const categories = ["CORE", "COMMON", "VERTICAL", "OPTIONAL", "PLATFORM"];
const actions = [
  "View",
  "Create",
  "Edit Draft",
  "Delete Draft",
  "Submit",
  "Approve",
  "Reject",
  "Post",
  "Cancel",
  "Reverse",
  "Print",
  "Export",
  "Import",
  "Download",
  "Admin",
];
const terms = [
  ["ONE_TIME", "One-time"],
  ["MONTHLY", "Monthly"],
  ["YEARLY", "Yearly"],
] as const;
const fees = [
  ["LICENSE", "License"],
  ["SUBSCRIPTION", "Subscription"],
  ["INSTALLATION", "Installation"],
  ["HOSTING", "Hosting"],
  ["MAINTENANCE", "Maintenance"],
  ["ADD_ON", "Add-on"],
] as const;
type Module = {
  code: string;
  name: string;
  category: string;
  dependencies: string[];
  active: boolean;
  mandatory: boolean;
};
type Feature = {
  code: string;
  name: string;
  module: string;
  actions: string[];
  dependencies: string[];
  active: boolean;
  mandatory: boolean;
};
type Plan = {
  id: string;
  plan_id: string;
  name: string;
  version: number;
  term: string;
  currency: string;
  status: string;
  effective_from: string;
  effective_to: string;
  modules: string[];
  grants: Record<string, string[]>;
  user_limit: number;
  branch_limit: number;
  storage_mb: number;
  trial_days: number;
  grace_days: number;
  portal_seats: number | null;
  maintenance_included: boolean;
  fees: {
    kind: string;
    frequency: string;
    amount: string;
    tax_rate: string;
    tax_treatment: string;
    add_on_code: string | null;
    add_on_limit: number | null;
    add_on_from: string | null;
    add_on_to: string | null;
  }[];
};
type Snapshot = {
  defaults: { currency: string; trialDays: number; graceDays: number };
  modules: Module[];
  features: Feature[];
  plans: Plan[];
};
type Tab = "module" | "feature" | "draft";
export function CatalogView() {
  const [term, setTerm] = useState("ONE_TIME");
  const [data, setData] = useState<Snapshot | null>(null),
    [tab, setTab] = useState<Tab>("module"),
    [count, setCount] = useState(1),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    fetch("/api/v1/auth/catalog", { cache: "no-store", signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setData(await response.json());
      })
      .catch(() => {
        if (!abort.signal.aborted) setError("The catalog is unavailable.");
      });
    return () => abort.abort();
  }, []);
  async function command(operation: string, body: object) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/v1/auth/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation, data: body }),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        throw new Error(
          response.status === 403
            ? "Your account cannot perform this transition. Approval requires an independent administrator."
            : typeof error?.message === "string"
              ? error.message
              : "Unable to save.",
        );
      }
      const snapshot = await fetch("/api/v1/auth/catalog", {
        cache: "no-store",
      });
      if (snapshot.ok) setData(await snapshot.json());
      setNotice("Saved.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to save.");
    } finally {
      setBusy(false);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const get = (name: string) => String(form.get(name) ?? "");
    if (tab !== "draft") {
      void command(tab, {
        code: get("code"),
        name: get("name"),
        category: get("category"),
        module: get("module"),
        mandatory: form.has("mandatory"),
        active: form.has("active"),
        dependencies: form.getAll("dependencies"),
        actions: form.getAll("actions"),
      });
      return;
    }
    const grants = Object.fromEntries(
      (data?.features ?? [])
        .map((f) => [f.code, form.getAll("action:" + f.code)] as const)
        .filter(([, selected]) => selected.length),
    );
    const feeLines = Array.from({ length: count }, (_, i) => ({
      kind: get("kind" + i),
      frequency: get("frequency" + i),
      amount: get("amount" + i),
      taxRate: get("taxRate" + i),
      taxTreatment: get("taxTreatment" + i),
      addOnCode: get("addOnCode" + i),
      addOnLimit:
        get("addOnLimit" + i) === "" ? null : Number(get("addOnLimit" + i)),
      addOnFrom: get("addOnFrom" + i),
      addOnTo: get("addOnTo" + i),
    }));
    void command("draft", {
      name: get("name"),
      planId: get("planId") || null,
      term: get("term"),
      currency: get("currency"),
      userLimit: Number(get("userLimit")),
      branchLimit: Number(get("branchLimit")),
      storageMb: Number(get("storageMb")),
      trialDays: Number(get("trialDays")),
      graceDays: Number(get("graceDays")),
      portalSeats:
        get("portalSeats") === "" ? null : Number(get("portalSeats")),
      maintenanceIncluded: form.has("maintenanceIncluded"),
      effectiveFrom: get("effectiveFrom"),
      effectiveTo: get("effectiveTo"),
      modules: form.getAll("modules"),
      grants,
      fees: feeLines,
    });
  }
  return (
    <div className="ns-shell ns-registry">
      <aside className="ns-sidebar">
        <div className="ns-sidebar-brand">
          <Brand />
        </div>
        <nav aria-label="Platform" className="ns-nav-group">
          <Link href="/dashboard">Overview</Link>
          <Link href="/companies">Companies</Link>
          <Link href="/catalog" aria-current="page">
            Catalog &amp; plans
          </Link>
        </nav>
      </aside>
      <div className="ns-main">
        <header className="ns-toolbar">
          <Link href="/dashboard">Platform overview</Link>
        </header>
        <main className="ns-workspace">
          <PageHeading
            parent="Platform"
            title="Catalog and plans"
            description="Define product modules, feature actions and versioned subscription pricing."
          />
          {error && <Feedback error>{error}</Feedback>}
          {notice && <Feedback>{notice}</Feedback>}
          {!data && !error && <Feedback>Loading catalog...</Feedback>}
          {data && (
            <>
              <section className="ns-card">
                <h2>Catalog and plan setup</h2>
                <Field label="Record type">
                  <select
                    value={tab}
                    onChange={(e) => {
                      setTab(e.target.value as Tab);
                      setError("");
                      setNotice("");
                    }}
                  >
                    <option value="module">Module</option>
                    <option value="feature">Feature</option>
                    <option value="draft">Plan version</option>
                  </select>
                </Field>
                <form key={tab} onSubmit={submit} className="ns-registry-form">
                  {tab !== "draft" ? (
                    <>
                      <Field label="Stable code">
                        <input
                          name="code"
                          maxLength={tab === "module" ? 30 : 60}
                          required
                        />
                      </Field>
                      <Field label="Name">
                        <input
                          name="name"
                          maxLength={tab === "module" ? 100 : 120}
                          required
                        />
                      </Field>
                      {tab === "module" ? (
                        <Field label="Category">
                          <select name="category">
                            {categories.map((value) => (
                              <option key={value}>{value}</option>
                            ))}
                          </select>
                        </Field>
                      ) : (
                        <Field label="Module">
                          <select name="module" required>
                            <option value="">Select a module</option>
                            {data.modules
                              .filter((m) => m.active)
                              .map((m) => (
                                <option key={m.code} value={m.code}>
                                  {m.name}
                                </option>
                              ))}
                          </select>
                        </Field>
                      )}
                      <fieldset>
                        <legend>Dependencies</legend>
                        {(tab === "module" ? data.modules : data.features)
                          .filter((entry) => entry.active)
                          .map((entry) => (
                            <label key={entry.code}>
                              <input
                                type="checkbox"
                                name="dependencies"
                                value={entry.code}
                              />
                              {entry.name}
                            </label>
                          ))}
                      </fieldset>
                      {tab === "feature" && (
                        <fieldset>
                          <legend>Supported actions</legend>
                          {actions.map((action) => (
                            <label key={action}>
                              <input
                                name="actions"
                                value={action}
                                type="checkbox"
                              />
                              {action}
                            </label>
                          ))}
                        </fieldset>
                      )}
                      <fieldset>
                        <legend>Availability</legend>
                        <label>
                          <input type="checkbox" name="active" defaultChecked />
                          Active
                        </label>
                        <label>
                          <input type="checkbox" name="mandatory" />
                          Mandatory core
                        </label>
                      </fieldset>
                    </>
                  ) : (
                    <>
                      <Field label="Version a plan">
                        <select name="planId">
                          <option value="">New plan</option>
                          {Array.from(
                            new Map(data.plans.map((p) => [p.plan_id, p.name])),
                          ).map(([id, name]) => (
                            <option value={id} key={id}>
                              {name}
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Field label="New plan name">
                        <input name="name" maxLength={100} />
                      </Field>
                      <Field label="Term">
                        <select
                          name="term"
                          value={term}
                          onChange={(event) => setTerm(event.target.value)}
                        >
                          {terms.map(([key, label]) => (
                            <option value={key} key={key}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Field label="Billing currency">
                        <input
                          name="currency"
                          maxLength={3}
                          defaultValue={data.defaults.currency}
                          required
                        />
                      </Field>
                      {(
                        [
                          ["userLimit", "User limit", 5, 1],
                          ["branchLimit", "Branch limit", 1, 1],
                          ["storageMb", "Storage limit (MB)", 1024, 100],
                          [
                            "trialDays",
                            "Trial days",
                            data.defaults.trialDays,
                            0,
                          ],
                          [
                            "graceDays",
                            "Grace days",
                            data.defaults.graceDays,
                            0,
                          ],
                        ] as const
                      ).map(([name, label, value, min]) => (
                        <Field label={label} key={name}>
                          <input
                            type="number"
                            name={name}
                            defaultValue={value}
                            min={min}
                            required
                          />
                        </Field>
                      ))}
                      <Field label="Portal seats (optional)">
                        <input name="portalSeats" type="number" min={0} />
                      </Field>
                      <Field label="Effective from">
                        <input type="date" name="effectiveFrom" required />
                      </Field>
                      <Field label="Effective through">
                        <input type="date" name="effectiveTo" required />
                      </Field>
                      <fieldset>
                        <legend>
                          Included services for the plan and trial
                        </legend>
                        <label>
                          <input
                            key={term}
                            type="checkbox"
                            name="maintenanceIncluded"
                            defaultChecked={term !== "ONE_TIME"}
                          />
                          Maintenance included
                        </label>
                        {data.modules
                          .filter((m) => m.active)
                          .map((m) => (
                            <label key={m.code}>
                              <input
                                type="checkbox"
                                name="modules"
                                value={m.code}
                                defaultChecked={m.mandatory}
                              />
                              {m.name}
                            </label>
                          ))}
                      </fieldset>
                      {data.features
                        .filter((f) => f.active)
                        .map((f) => (
                          <fieldset key={f.code}>
                            <legend>{f.name} actions</legend>
                            {f.actions.map((action) => (
                              <label key={action}>
                                <input
                                  type="checkbox"
                                  name={"action:" + f.code}
                                  value={action}
                                />
                                {action}
                              </label>
                            ))}
                          </fieldset>
                        ))}
                      {Array.from({ length: count }, (_, i) => (
                        <fieldset className="ns-registry-form" key={i}>
                          <legend>Fee {i + 1}</legend>
                          <Field label="Fee type">
                            <select name={"kind" + i}>
                              {fees.map(([key, label]) => (
                                <option value={key} key={key}>
                                  {label}
                                </option>
                              ))}
                            </select>
                          </Field>
                          <Field label="Frequency">
                            <select name={"frequency" + i}>
                              {terms.map(([key, label]) => (
                                <option value={key} key={key}>
                                  {label}
                                </option>
                              ))}
                            </select>
                          </Field>
                          <Field label="Amount">
                            <input
                              name={"amount" + i}
                              inputMode="decimal"
                              required
                            />
                          </Field>
                          <Field label="Tax rate (%)">
                            <input
                              name={"taxRate" + i}
                              inputMode="decimal"
                              defaultValue="0"
                              required
                            />
                          </Field>
                          <Field label="Tax treatment">
                            <select name={"taxTreatment" + i}>
                              <option value="EXCLUSIVE">Exclusive</option>
                              <option value="INCLUSIVE">Inclusive</option>
                            </select>
                          </Field>
                          <Field label="Add-on limit">
                            <input
                              name={"addOnLimit" + i}
                              type="number"
                              min={0}
                            />
                          </Field>
                          <Field label="Add-on effective from">
                            <input name={"addOnFrom" + i} type="date" />
                          </Field>
                          <Field label="Add-on effective through">
                            <input name={"addOnTo" + i} type="date" />
                          </Field>
                          <Field label="Add-on module">
                            <select name={"addOnCode" + i}>
                              <option value="">Select for add-on fees</option>
                              {data.modules
                                .filter(
                                  (m) => m.active && m.category === "OPTIONAL",
                                )
                                .map((m) => (
                                  <option key={m.code} value={m.code}>
                                    {m.name}
                                  </option>
                                ))}
                            </select>
                          </Field>
                        </fieldset>
                      ))}
                      <div>
                        <Button
                          type="button"
                          className="ns-secondary"
                          disabled={count >= 30}
                          onClick={() => setCount(count + 1)}
                        >
                          Add fee
                        </Button>{" "}
                        <Button
                          type="button"
                          className="ns-secondary"
                          disabled={count <= 1}
                          onClick={() => setCount(count - 1)}
                        >
                          Remove last fee
                        </Button>
                      </div>
                    </>
                  )}
                  <div>
                    <Button disabled={busy}>
                      {busy
                        ? "Saving..."
                        : tab === "draft"
                          ? "Save draft"
                          : "Add " + tab}
                    </Button>
                  </div>
                </form>
              </section>
              <section className="ns-card">
                <h2>Modules and features</h2>
                <div className="ns-table-wrap">
                  <table className="ns-table">
                    <thead>
                      <tr>
                        <th>Code</th>
                        <th>Name</th>
                        <th>Scope</th>
                        <th>Dependencies</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...data.modules, ...data.features].map((entry) => (
                        <tr
                          key={
                            ("category" in entry ? "module:" : "feature:") +
                            entry.code
                          }
                        >
                          <th scope="row">{entry.code}</th>
                          <td>{entry.name}</td>
                          <td>
                            {"category" in entry
                              ? entry.category
                              : entry.module}
                          </td>
                          <td>{entry.dependencies.join(", ") || "None"}</td>
                          <td>
                            {entry.active
                              ? entry.mandatory
                                ? "Mandatory"
                                : "Active"
                              : "Inactive"}
                          </td>
                        </tr>
                      ))}
                      {!data.modules.length && (
                        <tr>
                          <td colSpan={5}>No modules registered.</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
              <section className="ns-card">
                <h2>Plan versions</h2>
                <div className="ns-table-wrap">
                  <table className="ns-table">
                    <thead>
                      <tr>
                        <th>Plan</th>
                        <th>Term</th>
                        <th>Effective dates</th>
                        <th>Status</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.plans.map((p) => (
                        <tr key={p.id}>
                          <th scope="row">
                            {p.name} v{p.version}
                            <details>
                              <summary>Plan details</summary>
                              <p>
                                {p.user_limit} users / {p.branch_limit} branches
                                / {p.storage_mb} MB
                              </p>
                              <p>
                                {p.trial_days} trial days / {p.grace_days} grace
                                days
                              </p>
                              {p.portal_seats !== null && (
                                <p>{p.portal_seats} portal seats</p>
                              )}
                              <p>
                                Maintenance{" "}
                                {p.maintenance_included
                                  ? "included"
                                  : "separate"}
                              </p>
                              <p>Modules: {p.modules.join(", ")}</p>
                              <ul>
                                {Object.entries(p.grants).map(
                                  ([feature, actions]) => (
                                    <li key={feature}>
                                      {feature}: {actions.join(", ")}
                                    </li>
                                  ),
                                )}
                              </ul>
                              <strong>Fees ({p.fees.length})</strong>
                              {p.fees.map((fee, i) => (
                                <div key={i}>
                                  {fee.kind} {p.currency} {fee.amount} /{" "}
                                  {fee.frequency} ({fee.tax_rate}%{" "}
                                  {fee.tax_treatment.toLowerCase()})
                                  {fee.add_on_code && (
                                    <div>
                                      {fee.add_on_code}: limit{" "}
                                      {fee.add_on_limit}, {fee.add_on_from} to{" "}
                                      {fee.add_on_to}
                                    </div>
                                  )}
                                </div>
                              ))}
                            </details>
                          </th>
                          <td>{terms.find(([id]) => id === p.term)?.[1]}</td>
                          <td>
                            {p.effective_from.slice(0, 10)} to{" "}
                            {p.effective_to.slice(0, 10)}
                          </td>
                          <td>{p.status}</td>
                          <td>
                            {p.status !== "RETIRED" && (
                              <Button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void command(
                                    p.status === "DRAFT"
                                      ? "approve"
                                      : p.status === "APPROVED"
                                        ? "publish"
                                        : "retire",
                                    { id: p.id },
                                  )
                                }
                              >
                                {p.status === "DRAFT"
                                  ? "Approve"
                                  : p.status === "APPROVED"
                                    ? "Publish"
                                    : "Retire"}
                              </Button>
                            )}
                          </td>
                        </tr>
                      ))}
                      {!data.plans.length && (
                        <tr>
                          <td colSpan={5}>No plan versions saved.</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
