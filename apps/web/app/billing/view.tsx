"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { Button, Feedback, Field, PageHeading } from "../components/admin-ui";

const base = "/api/v1/auth/";
type Company = { id: string; display_name: string; code: string };
type Plan = {
  id: string;
  name: string;
  version: number;
  term: string;
  status: string;
};
type Funding = {
  id: string;
  kind: string;
  channel: string;
  reference: string;
  payer: string;
  date: string;
  amount: string;
  verified: boolean;
  independent: boolean;
  unallocated: string | null;
};
type Invoice = {
  id: string;
  number: number;
  starts_on: string;
  ends_on: string | null;
  currency: string;
  total: string;
  outstanding: string;
  applied: boolean;
  requested: boolean;
  independent: boolean;
  lines: { kind: string; fee: string; tax: string; total: string }[];
  evidence: Funding[];
};
type Billing = {
  contract: { plan: string } | null;
  license: { state: string; nextStart: string | null };
  invoices: Invoice[];
};
type Command = "ISSUE" | "RECORD" | "VERIFY" | "REQUEST" | "APPROVE";

async function request<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(base + path, { cache: "no-store", signal });
  if (!response.ok) throw new Error("Billing information is unavailable.");
  return response.json();
}

export function BillingView() {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [company, setCompany] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const [billing, setBilling] = useState<Billing | null>(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const cancel = new AbortController();
    request<{ items: Company[] }>(
      "companies?q=" + encodeURIComponent(filter),
      cancel.signal,
    )
      .then((payload) => setCompanies(payload.items))
      .catch(() => {
        if (!cancel.signal.aborted) setError("Company search is unavailable.");
      });
    return () => cancel.abort();
  }, [filter]);

  useEffect(() => {
    const cancel = new AbortController();
    request<{ plans: Plan[] }>("catalog", cancel.signal)
      .then((payload) =>
        setPlans(payload.plans.filter((plan) => plan.status === "PUBLISHED")),
      )
      .catch(() => {
        if (!cancel.signal.aborted)
          setError("Published plans are unavailable.");
      });
    return () => cancel.abort();
  }, []);

  useEffect(() => {
    if (!company) return;
    const cancel = new AbortController();
    request<Billing>("billing?company=" + company, cancel.signal)
      .then(setBilling)
      .catch(() => {
        if (!cancel.signal.aborted)
          setError("Billing information is unavailable.");
      });
    return () => cancel.abort();
  }, [company, revision]);

  async function send(
    operation: Command,
    data: Record<string, FormDataEntryValue>,
  ) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(base + "billing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: crypto.randomUUID(),
          ...data,
          operation,
          company,
        }),
      });
      if (!response.ok) {
        const problem = await response.json();
        throw new Error(
          typeof problem.message === "string"
            ? problem.message
            : "Billing action failed.",
        );
      }
      if (operation === "RECORD")
        setNotice("Evidence recorded. An independent verifier must check it.");
      else if (operation === "APPROVE")
        setNotice("Paid license term approved.");
      else setNotice("Billing action saved.");
      setRevision((value) => value + 1);
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Billing action failed.",
      );
    } finally {
      setBusy(false);
    }
  }

  function submit(
    event: FormEvent<HTMLFormElement>,
    operation: "ISSUE" | "RECORD",
    invoice?: string,
  ) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    void send(operation, { ...data, ...(invoice ? { invoice } : {}) });
  }

  return (
    <main className="ns-workspace">
      <PageHeading
        parent="Platform"
        title="Subscription billing"
        description="Issue invoices, verify funding and approve paid license terms."
      />
      <Link href="/dashboard">Back to dashboard</Link>
      {error && <Feedback error>{error}</Feedback>}
      {notice && <Feedback>{notice}</Feedback>}
      <section className="ns-card">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setFilter(search);
          }}
        >
          <Field label="Find a company">
            <input
              value={search}
              maxLength={80}
              onChange={(event) => setSearch(event.target.value)}
            />
          </Field>
          <Button disabled={busy}>Search</Button>
        </form>
        <Field label="Company">
          <select
            value={company}
            disabled={busy}
            onChange={(event) => {
              setBilling(null);
              setError("");
              setNotice("");
              setCompany(event.target.value);
            }}
          >
            <option value="">Select a company</option>
            {companies.map((item) => (
              <option key={item.id} value={item.id}>
                {item.display_name} ({item.code})
              </option>
            ))}
          </select>
        </Field>
      </section>
      {company && !billing && !error && <Feedback>Loading invoices…</Feedback>}
      {billing && (
        <section className="ns-card">
          <h2>License: {billing.license.state}</h2>
          {billing.license.nextStart && (
            <p>
              Next term starts{" "}
              {new Date(billing.license.nextStart).toISOString()} (UTC)
            </p>
          )}
          {!billing.invoices.some((invoice) => !invoice.applied) && (
            <form onSubmit={(event) => submit(event, "ISSUE")}>
              {!billing.contract && (
                <Field label="Published plan">
                  <select name="plan" required>
                    <option value="">Select a published plan</option>
                    {plans.map((plan) => (
                      <option key={plan.id} value={plan.id}>
                        {plan.name} v{plan.version} · {plan.term}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              <Field label="Company-local term start">
                <input
                  type="date"
                  name="start"
                  required
                  defaultValue={billing.invoices[0]?.ends_on ?? ""}
                />
              </Field>
              <Button disabled={busy}>
                {billing.contract ? "Issue renewal invoice" : "Issue invoice"}
              </Button>
            </form>
          )}
        </section>
      )}
      {billing?.invoices.map((invoice) => {
        const funded = /^0(?:\.0+)?$/.test(invoice.outstanding);
        return (
          <section className="ns-card" key={invoice.id}>
            <h2>Invoice #{invoice.number}</h2>
            <p>
              {invoice.starts_on} to {invoice.ends_on ?? "perpetual"} ·{" "}
              {invoice.currency} {invoice.total} ·{" "}
              {invoice.applied
                ? "License approved"
                : funded
                  ? "Funded"
                  : "Outstanding " + invoice.outstanding}
            </p>
            <ul>
              {invoice.lines.map((line, index) => (
                <li key={index}>
                  {line.kind}: {invoice.currency} {line.total} (tax {line.tax})
                </li>
              ))}
            </ul>
            {invoice.evidence.length > 0 && (
              <ul>
                {invoice.evidence.map((item) => (
                  <li key={item.id}>
                    <p>
                      {item.kind} {item.reference} · {item.channel} ·{" "}
                      {item.payer} · {item.date} · {invoice.currency}{" "}
                      {item.amount} ·{" "}
                      {item.verified ? "Verified" : "Unverified"}
                    </p>
                    {!item.verified && item.independent && !invoice.applied && (
                      <Button
                        disabled={busy}
                        onClick={() =>
                          void send("VERIFY", {
                            id: item.id,
                            invoice: invoice.id,
                          })
                        }
                      >
                        Verify funding
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {!invoice.applied && !funded && (
              <form onSubmit={(event) => submit(event, "RECORD", invoice.id)}>
                <Field label="Evidence type">
                  <select name="kind">
                    <option value="RECEIPT">Receipt</option>
                    <option value="CREDIT">Approved credit</option>
                  </select>
                </Field>
                <Field label="Receipt channel">
                  <select name="channel">
                    {["BANK", "CASH", "MFS", "CHEQUE", "GATEWAY"].map(
                      (channel) => (
                        <option key={channel}>{channel}</option>
                      ),
                    )}
                  </select>
                </Field>
                <Field label="Receipt or credit reference">
                  <input name="reference" maxLength={100} required />
                </Field>
                <Field label="Payer or credit beneficiary">
                  <input name="payer" maxLength={150} required />
                </Field>
                <Field label="Evidence date">
                  <input type="date" name="date" required />
                </Field>
                <Field label={"Amount (" + invoice.currency + ")"}>
                  <input
                    name="amount"
                    inputMode="decimal"
                    pattern="[0-9]+(\.[0-9]{1,2})?"
                    maxLength={19}
                    required
                  />
                </Field>
                <Button disabled={busy}>Record evidence</Button>
              </form>
            )}
            {!invoice.applied &&
              funded &&
              (!invoice.requested || !invoice.independent) && (
                <Button
                  disabled={busy}
                  onClick={() => void send("REQUEST", { invoice: invoice.id })}
                >
                  {invoice.requested
                    ? "Refresh approval request"
                    : "Request license approval"}
                </Button>
              )}
            {!invoice.applied &&
              funded &&
              invoice.requested &&
              invoice.independent && (
                <Button
                  disabled={busy}
                  onClick={() => void send("APPROVE", { invoice: invoice.id })}
                >
                  Approve paid term
                </Button>
              )}
          </section>
        );
      })}
    </main>
  );
}
