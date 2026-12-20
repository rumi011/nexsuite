"use client";

import { useEffect, useState, type FormEvent } from "react";
import { CompanyPicker } from "../../components/company-picker";
import {
  Button,
  Feedback,
  Field,
  PageHeading,
  StatusBadge,
} from "../../components/admin-ui";

type Plan = {
  id: string;
  name: string;
  version: number;
  trial_days: number;
  status: string;
};
type Operation = "TRIAL" | "SUSPEND" | "LIFT";
type Overview = {
  facts: {
    reference: string | null;
    version: number;
    state: string;
    endsAt: string | null;
    nextStart: string | null;
  };
  changes: {
    id: string;
    kind: Operation | "PAID";
    reason: string;
    approved_at: string | null;
    dismissed_at: string | null;
  }[];
  emergencies: {
    id: string;
    reason: string;
    review_due_at: string;
    reviewed_at: string | null;
    confirmed: boolean | null;
    overdue: boolean;
  }[];
};
const operations: Record<Operation, string> = {
  TRIAL: "Issue trial",
  SUSPEND: "Suspend access",
  LIFT: "Lift suspension",
};
const base = "/api/v1/auth/";

async function read<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(base + url, { cache: "no-store", signal });
  if (!response.ok)
    throw new Error("Current license information is unavailable.");
  return response.json();
}

export function LicenseView() {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [company, setCompany] = useState("");
  const [operation, setOperation] = useState<Operation>("TRIAL");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const cancel = new AbortController();
    read<{ plans: Plan[] }>("catalog", cancel.signal)
      .then((data) =>
        setPlans(
          data.plans.filter(
            (plan) => plan.status === "PUBLISHED" && plan.trial_days > 0,
          ),
        ),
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
    read<Overview>("licenses?company=" + company, cancel.signal)
      .then(setOverview)
      .catch(() => {
        if (!cancel.signal.aborted)
          setError("Current license information is unavailable.");
      });
    return () => cancel.abort();
  }, [company, revision]);

  useEffect(() => {
    const deadline = Math.min(
      ...(overview?.emergencies ?? [])
        .filter((item) => !item.reviewed_at && !item.overdue)
        .map((item) => Date.parse(item.review_due_at)),
    );
    if (!Number.isFinite(deadline)) return;
    const timer = window.setTimeout(
      () => setRevision((value) => value + 1),
      Math.max(1000, deadline - Date.now() + 250),
    );
    return () => window.clearTimeout(timer);
  }, [overview]);

  async function send(
    id: string,
    action: "APPROVE" | "DISMISS" | "REVIEW_EMERGENCY" | Operation,
    form?: FormData,
    confirmed?: boolean,
  ) {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(base + "licenses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id,
          company,
          operation: action,
          version: overview?.facts.version,
          reason: form?.get("reason"),
          plan: form?.get("plan"),
          startsOn: form?.get("start"),
          code: form?.get("code"),
          confirmed,
        }),
      });
      if (!response.ok) {
        const problem = await response.json();
        throw new Error(
          typeof problem.message === "string"
            ? problem.message
            : "The license request was not saved.",
        );
      }
      setNotice(
        action === "REVIEW_EMERGENCY"
          ? "Review recorded. Suspension remains in effect."
          : action === "APPROVE"
            ? "Existing request applied."
            : "License action saved.",
      );
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "The license request was not saved.",
      );
    } finally {
      setOverview(null);
      setRevision((value) => value + 1);
      setSaving(false);
    }
  }

  function propose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void send(
      crypto.randomUUID(),
      operation,
      new FormData(event.currentTarget),
    );
  }

  return (
    <div className="ns-feature-page">
      <PageHeading
        parent="Platform"
        title="Company licenses"
        description="Issue trials and review company license changes."
      />
      {error && <Feedback error>{error}</Feedback>}
      {notice && <Feedback>{notice}</Feedback>}
      <CompanyPicker
        value={company}
        busy={saving}
        onChange={(value) => {
          setOverview(null);
          setCompany(value);
          setError("");
          setNotice("");
        }}
      />
      {!company && (
        <section className="ns-card ns-empty">
          <p>
            Select a company to review its license, submit changes, or act on
            license history.
          </p>
        </section>
      )}
      {company && !overview && !error && <p role="status">Loading license…</p>}
      {overview && (
        <section className="ns-card">
          <div className="ns-card-header">
            <h2>{overview.facts.reference ?? "No license issued"}</h2>
            <StatusBadge state={overview.facts.state} />
          </div>
          {overview.facts.endsAt && (
            <p>
              Current term ends {new Date(overview.facts.endsAt).toISOString()}
            </p>
          )}
          {overview.facts.nextStart && (
            <p>
              Next term starts{" "}
              {new Date(overview.facts.nextStart).toISOString()}
            </p>
          )}
          <form onSubmit={propose}>
            <Field label="License operation">
              <select
                value={operation}
                onChange={(event) =>
                  setOperation(event.target.value as Operation)
                }
              >
                {Object.entries(operations).map(([key, value]) => (
                  <option key={key} value={key}>
                    {value}
                  </option>
                ))}
              </select>
            </Field>
            {operation === "TRIAL" && (
              <>
                <Field label="Published plan">
                  <select name="plan" required>
                    <option value="">Select a published plan</option>
                    {plans.map((plan) => (
                      <option key={plan.id} value={plan.id}>
                        {plan.name} v{plan.version} · {plan.trial_days} days
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Company-local start date">
                  <input type="date" name="start" required />
                </Field>
              </>
            )}
            <Field label="Reason">
              <textarea name="reason" required maxLength={500} />
            </Field>

            <Button disabled={saving}>Apply license change</Button>
          </form>
        </section>
      )}
      {overview && overview.emergencies.length > 0 && (
        <section className="ns-card">
          <h2>Emergency reviews</h2>
          <ul>
            {overview.emergencies.map((item) => (
              <li key={item.id}>
                <p>{item.reason}</p>
                <p>
                  Review due {new Date(item.review_due_at).toLocaleString()}
                </p>
                {item.overdue && (
                  <Feedback error>Historical review deadline missed.</Feedback>
                )}
                {item.reviewed_at ? (
                  <p>{item.confirmed ? "Confirmed" : "Rejected"}</p>
                ) : (
                  <>
                    <Button
                      disabled={saving}
                      onClick={() =>
                        void send(item.id, "REVIEW_EMERGENCY", undefined, true)
                      }
                    >
                      Confirm
                    </Button>
                    <Button
                      disabled={saving}
                      onClick={() =>
                        void send(item.id, "REVIEW_EMERGENCY", undefined, false)
                      }
                    >
                      Reject
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {overview && overview.changes.length > 0 && (
        <section className="ns-card">
          <h2>Recent changes</h2>
          <ul>
            {overview.changes.map((change) => (
              <li key={change.id}>
                <strong>
                  {change.kind === "PAID"
                    ? "Paid subscription"
                    : operations[change.kind]}
                </strong>{" "}
                ·{" "}
                {change.approved_at
                  ? "Applied"
                  : change.dismissed_at
                    ? "Dismissed"
                    : "Existing pending request"}
                <p>{change.reason}</p>
                {!change.approved_at && !change.dismissed_at && (
                  <>
                    <Button
                      disabled={saving}
                      onClick={() => void send(change.id, "APPROVE")}
                    >
                      Apply request
                    </Button>
                    <Button
                      disabled={saving}
                      onClick={() => void send(change.id, "DISMISS")}
                    >
                      Dismiss request
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
