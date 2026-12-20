"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { Button, Feedback, Field, PageHeading } from "../components/admin-ui";

type Grant = { feature: string; action: string; module?: string };
type Team = {
  seats: {
    state: string;
    limit: number | null;
    used: number;
    reserved: number;
  };
  allowed?: Grant[];
  users?: {
    id: string;
    login: string;
    email: string;
    status: string;
    role: string;
    self: boolean;
    grants: Grant[];
  }[];
  invites?: { id: string; email: string; expires_at: string }[];
  changes?: { id: string; target: string; role: string; grants: Grant[] }[];
};
const base = "/api/v1/auth/";
export function TeamView({ platform }: { platform: boolean }) {
  const [companies, setCompanies] = useState<
    { id: string; display_name: string }[]
  >([]);
  const [company, setCompany] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [data, setData] = useState<Team | null>(null);
  const [revision, setRevision] = useState(0);
  const [link, setLink] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState("");
  useEffect(() => {
    if (!platform) return;
    const controller = new AbortController();
    void fetch(base + "companies?q=" + encodeURIComponent(query), {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setCompanies((await response.json()).items);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError("Company list is unavailable.");
      });
    return () => controller.abort();
  }, [platform, query]);
  useEffect(() => {
    if (platform && !company) return;
    const controller = new AbortController();
    const params = new URLSearchParams(
      platform ? { company } : { q: query, page: String(page) },
    );
    void fetch(base + "team?" + params, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok)
          throw new Error(
            response.status === 403
              ? "Live company access is required."
              : "User status is unavailable.",
          );
        setData(await response.json());
      })
      .catch((failure: Error) => {
        if (!controller.signal.aborted) setError(failure.message);
      });
    return () => controller.abort();
  }, [company, query, page, platform, revision]);

  async function command(operation: string, fields: Record<string, unknown>) {
    setBusy(true);
    setError("");
    setNotice("");
    setLink("");
    try {
      const response = await fetch(base + "team", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation,
          ...fields,
          ...(platform ? { company } : {}),
        }),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(
          typeof result.message === "string"
            ? result.message
            : "User action failed.",
        );
      if (result.code)
        setLink(location.origin + "/activate-admin#team." + result.code);
      setNotice(
        operation === "REQUEST"
          ? "Access request " +
              result.id +
              " submitted for independent approval."
          : "User action saved.",
      );
      setEdit("");
      setRevision((value) => value + 1);
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "User action failed.",
      );
    } finally {
      setBusy(false);
    }
  }
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setQuery(String(new FormData(event.currentTarget).get("search") ?? ""));
    setPage(0);
  }
  const writable =
    data?.seats.state === "ACTIVE" || data?.seats.state === "TRIAL";
  return (
    <main className="ns-workspace">
      <PageHeading
        parent={platform ? "Platform" : "Company"}
        title={platform ? "Company user seats" : "Company users"}
        description={
          platform
            ? "Review capacity and independently approve access requests."
            : "Manage memberships and request licensed access."
        }
      />
      <Link href="/dashboard">Back to dashboard</Link>
      {error && <Feedback error>{error}</Feedback>}
      {notice && <Feedback>{notice}</Feedback>}
      <section className="ns-card">
        <form onSubmit={search}>
          <Field label={platform ? "Find a company" : "Find a user"}>
            <input name="search" maxLength={80} />
          </Field>
          <Button disabled={busy}>Search</Button>
        </form>
        {platform && (
          <Field label="Company">
            <select
              disabled={busy}
              value={company}
              onChange={(event) => {
                setCompany(event.target.value);
                setData(null);
                setError("");
              }}
            >
              <option value="">Select a company</option>
              {companies.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.display_name}
                </option>
              ))}
            </select>
          </Field>
        )}
        {data && (
          <p>
            License: {data.seats.state} · Used {data.seats.used} · Reserved{" "}
            {data.seats.reserved} · Limit {data.seats.limit ?? "Unavailable"}
          </p>
        )}
      </section>
      {data && !platform && writable && (
        <section className="ns-card">
          <h2>Invite a user</h2>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void command(
                "INVITE",
                Object.fromEntries(new FormData(event.currentTarget)),
              );
            }}
          >
            <Field label="Email">
              <input name="email" type="email" required maxLength={254} />
            </Field>
            <Field label="Contact phone">
              <input name="mobile" type="tel" required maxLength={20} />
            </Field>
            <Field label="Company login identifier">
              <input
                name="login"
                required
                maxLength={100}
                pattern="[a-z0-9][a-z0-9._\-]*"
              />
            </Field>
            <Button disabled={busy}>Reserve and invite</Button>
          </form>
          {link && (
            <>
              <p>Send this one-time link privately to the invitee.</p>
              <Field label="Activation link">
                <input
                  readOnly
                  value={link}
                  onFocus={(event) => event.target.select()}
                />
              </Field>
            </>
          )}
          {data.invites?.map((item) => (
            <p key={item.id}>
              {item.email} · Expires{" "}
              {new Date(item.expires_at).toLocaleString()}{" "}
              <Button
                disabled={busy}
                onClick={() => void command("CANCEL", { id: item.id })}
              >
                Cancel invitation
              </Button>
            </p>
          ))}
        </section>
      )}
      {data?.users && (
        <section className="ns-card">
          <h2>Memberships</h2>
          {data.users.map((user) => (
            <div key={user.id}>
              <p>
                {user.email} ({user.login}) · {user.role} · {user.status}
              </p>
              {writable &&
                !user.self &&
                ["ACTIVE", "SUSPENDED"].includes(user.status) && (
                  <>
                    {user.status === "ACTIVE" && (
                      <Button
                        disabled={busy}
                        onClick={() => void command("DISABLE", { id: user.id })}
                      >
                        Disable
                      </Button>
                    )}
                    {user.status === "SUSPENDED" &&
                      user.role === "USER" &&
                      !user.grants.length && (
                        <Button
                          disabled={busy}
                          onClick={() =>
                            void command("RESTORE", { id: user.id })
                          }
                        >
                          Restore
                        </Button>
                      )}
                    <Button disabled={busy} onClick={() => setEdit(user.id)}>
                      Request role or access
                    </Button>
                    {edit === user.id && (
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          const form = new FormData(event.currentTarget);
                          void command("REQUEST", {
                            id: user.id,
                            role: form.get("role"),
                            grants: form
                              .getAll("grant")
                              .map((value) => JSON.parse(String(value))),
                          });
                        }}
                      >
                        <Field label="Role">
                          <select name="role" defaultValue={user.role}>
                            <option>USER</option>
                            <option>ADMIN</option>
                          </select>
                        </Field>
                        {data.allowed?.map((grant) => (
                          <label key={grant.feature + ":" + grant.action}>
                            <input
                              type="checkbox"
                              name="grant"
                              value={JSON.stringify({
                                feature: grant.feature,
                                action: grant.action,
                              })}
                              defaultChecked={user.grants.some(
                                (old) =>
                                  old.feature === grant.feature &&
                                  old.action === grant.action,
                              )}
                            />
                            {grant.module} · {grant.feature} · {grant.action}
                          </label>
                        ))}
                        <Button disabled={busy}>Submit for approval</Button>
                      </form>
                    )}
                  </>
                )}
            </div>
          ))}
          {page > 0 && (
            <Button onClick={() => setPage(page - 1)}>Previous</Button>
          )}
          {data.users.length === 25 && page < 999 && (
            <Button onClick={() => setPage(page + 1)}>Next</Button>
          )}
        </section>
      )}
      {data?.changes && (
        <section className="ns-card">
          <h2>Pending access approvals</h2>
          {data.changes.map((change) => (
            <div key={change.id}>
              <p>
                Request {change.id} · Membership {change.target} · {change.role}
              </p>
              <ul>
                {change.grants.map((grant) => (
                  <li key={grant.feature + ":" + grant.action}>
                    {grant.feature} · {grant.action}
                  </li>
                ))}
              </ul>
              <Button
                disabled={!writable || busy}
                onClick={() => void command("APPROVE", { id: change.id })}
              >
                Approve access
              </Button>
            </div>
          ))}
        </section>
      )}
    </main>
  );
}
