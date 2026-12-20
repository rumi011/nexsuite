"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { Button, Feedback, Field, PageHeading } from "../components/admin-ui";

const base = "/api/v1/auth/";
type Company = { id: string; display_name: string; code: string };
type Details = {
  email: string | null;
  license: { state: string } | null;
  invites: {
    id: string;
    expires_at: string;
    status: string;
    independent: boolean;
  }[];
};

export function InitialAdminView() {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [company, setCompany] = useState("");
  const [filter, setFilter] = useState("");
  const [details, setDetails] = useState<Details | null>(null);
  const [link, setLink] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(base + "companies?q=" + encodeURIComponent(filter), {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setCompanies((await response.json()).items);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError("Company search is unavailable.");
      });
    return () => controller.abort();
  }, [filter]);
  useEffect(() => {
    if (!company) return;
    const controller = new AbortController();
    void fetch(base + "initial-admin?company=" + company, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setDetails(await response.json());
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError("Invitation status is unavailable.");
      });
    return () => controller.abort();
  }, [company, revision]);

  async function send(
    operation: string,
    data: { id?: string; mobile?: FormDataEntryValue | null },
  ) {
    setError("");
    setBusy(true);
    try {
      const response = await fetch(base + "initial-admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation, company, ...data }),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(
          typeof result.message === "string"
            ? result.message
            : "Invitation action failed.",
        );
      setLink(
        result.code ? location.origin + "/activate-admin#" + result.code : "",
      );
      setRevision((value) => value + 1);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Invitation action failed.",
      );
    } finally {
      setBusy(false);
    }
  }
  function reserve(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void send("RESERVE", {
      mobile: new FormData(event.currentTarget).get("mobile"),
    });
  }
  const locked = details?.invites.some((invite) =>
    ["Accepted", "Reserved", "Invited"].includes(invite.status),
  );
  const eligible =
    details?.license?.state === "ACTIVE" || details?.license?.state === "TRIAL";
  return (
    <main className="ns-workspace">
      <PageHeading
        parent="Platform"
        title="Initial company administrator"
        description="Reserve a licensed seat and approve an activation invitation."
      />
      <Link href="/dashboard">Back to dashboard</Link>
      {error && <Feedback error>{error}</Feedback>}
      <section className="ns-card">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setFilter(
              String(new FormData(event.currentTarget).get("search") ?? ""),
            );
          }}
        >
          <Field label="Find a company">
            <input name="search" maxLength={80} />
          </Field>
          <Button disabled={busy}>Search</Button>
        </form>
        <Field label="Company">
          <select
            value={company}
            disabled={busy}
            onChange={(event) => {
              setDetails(null);
              setLink("");
              setError("");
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
      {details && (
        <section className="ns-card">
          <p>Registered admin email: {details.email ?? "Not registered"}</p>
          <p>License: {details.license?.state ?? "Unavailable"}</p>
          {!eligible && (
            <p>
              Assign and approve a published plan first in{" "}
              <Link href="/licenses">Company licenses</Link> or{" "}
              <Link href="/billing">Subscription billing</Link>.
            </p>
          )}
          {eligible && details.email && !locked && (
            <form onSubmit={reserve}>
              <Field label="Admin contact phone">
                <input name="mobile" type="tel" maxLength={20} required />
              </Field>
              <Button disabled={busy}>Reserve admin seat</Button>
            </form>
          )}
          {details.invites.map((item) => (
            <div key={item.id}>
              <p>
                {item.status} · Expires{" "}
                {new Date(item.expires_at).toLocaleString()}
              </p>
              {item.status === "Reserved" && item.independent && (
                <Button
                  disabled={busy || !eligible}
                  onClick={() => void send("APPROVE", { id: item.id })}
                >
                  Approve invitation
                </Button>
              )}
              {["Reserved", "Invited"].includes(item.status) && (
                <Button
                  disabled={busy}
                  onClick={() => void send("CANCEL", { id: item.id })}
                >
                  Cancel reservation
                </Button>
              )}
            </div>
          ))}
          {link && (
            <>
              <p>
                Send this one-time link privately to the registered
                administrator. The link is shown only now.
              </p>
              <Field label="Activation link">
                <input
                  readOnly
                  value={link}
                  onFocus={(event) => event.target.select()}
                />
              </Field>
            </>
          )}
        </section>
      )}
    </main>
  );
}
