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
    <div className="ns-feature-page">
      <PageHeading
        parent={platform ? "Platform" : "Company"}
        title={platform ? "Company user seats" : "Company users"}
        description={
          platform
            ? "Review capacity and independently approve access requests."
            : "Manage memberships and request licensed access."
        }
      />
      {error && <Feedback error>{error}</Feedback>}
      {notice && <Feedback>{notice}</Feedback>}
      {platform ? (
        <CompanyPicker
          value={company}
          busy={busy}
          onChange={(value) => {
            setCompany(value);
            setData(null);
            setError("");
            setNotice("");
          }}
        />
      ) : (
        <section className="ns-card">
          <form className="ns-company-search" onSubmit={search}>
            <Field label="Find a user">
              <input
                type="search"
                name="search"
                maxLength={80}
                placeholder="Email or login identifier"
              />
            </Field>
            <Button className="ns-secondary" disabled={busy}>
              Search
            </Button>
          </form>
        </section>
      )}
      {platform && !company && (
        <section className="ns-card ns-empty">
          <p>
            Select a company to see licensed seat usage and pending access
            requests.
          </p>
        </section>
      )}
      {(company || !platform) && !data && !error && (
        <Feedback>Loading company users…</Feedback>
      )}
      {data && (
        <section className="ns-card">
          <h2>Seat usage</h2>
          <dl className="ns-seat-summary">
            <div>
              <dt>License</dt>
              <dd>
                <StatusBadge state={data.seats.state ?? "Unavailable"} />
              </dd>
            </div>
            <div>
              <dt>Used</dt>
              <dd>{data.seats.used}</dd>
            </div>
            <div>
              <dt>Reserved</dt>
              <dd>{data.seats.reserved}</dd>
            </div>
            <div>
              <dt>Limit</dt>
              <dd>{data.seats.limit ?? "Unavailable"}</dd>
            </div>
          </dl>
        </section>
      )}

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
          {data.users.length === 0 && <p>No memberships match this search.</p>}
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
          {data.changes.length === 0 && <p>No access requests are pending.</p>}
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
    </div>
  );
}
