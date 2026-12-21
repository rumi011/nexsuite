"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button, Feedback, Field } from "../../components/admin-ui";
import { ShortReference } from "../../components/list-tools";
import { price, type Detail, type Listing } from "./hajj-package-model";
import { packageRequest } from "./hajj-package-request";

export function HajjPackageHolds() {
  const [packages, setPackages] = useState<Listing>();
  const [query, setQuery] = useState("");
  const [id, setId] = useState("");
  const [search, setSearch] = useState("");
  const [item, setItem] = useState<Detail>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    packageRequest<Listing>({ q: query }, undefined, abort.signal)
      .then(setPackages)
      .catch((failure: Error) => {
        if (!abort.signal.aborted) setError(failure.message);
      });
    return () => abort.abort();
  }, [query]);
  useEffect(() => {
    if (!id) return;
    const abort = new AbortController();
    packageRequest<Detail>({ id, caseSearch: search }, undefined, abort.signal)
      .then(setItem)
      .catch((failure: Error) => {
        if (!abort.signal.aborted) setError(failure.message);
      });
    return () => abort.abort();
  }, [id, search, revision]);
  function selectPackage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!item || item.id !== id || busy) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    setSaved(false);
    void packageRequest(
      {},
      {
        operation: "HOLD",
        id,
        caseId: data.get("case"),
        room: data.get("room"),
        version: String(item.version),
        upgrade: data.has("upgrade"),
      },
    )
      .then(() => {
        setSaved(true);
        setRevision((value) => value + 1);
      })
      .catch((failure: Error) => setError(failure.message))
      .finally(() => setBusy(false));
  }
  return (
    <>
      <section className="ns-card">
        <h2>Pre-registration packages</h2>
        <Field label="Search package names">
          <input
            type="search"
            maxLength={80}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </Field>
        <Field label="Package">
          <select
            value={id}
            onChange={(event) => {
              setId(event.target.value);
              setItem(undefined);
              setSearch("");
              setSaved(false);
              setError("");
            }}
          >
            <option value="">Select package</option>
            {packages?.items.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name} ({entry.year})
              </option>
            ))}
          </select>
        </Field>
        {error && <Feedback error>{error}</Feedback>}
        {saved && <Feedback>Package hold saved.</Feedback>}
      </section>
      {item?.id === id && (
        <>
          {item.cases && (
            <section className="ns-card">
              <h2>Optional pre-registration package hold</h2>
              <p>Holds last 24 hours and do not confirm a booking.</p>
              <Field label="Find pre-registered pilgrim">
                <input
                  type="search"
                  maxLength={80}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </Field>
              {item.cases.length ? (
                <form className="ns-registry-form" onSubmit={selectPackage}>
                  <Field label="Pre-registration">
                    <select name="case" required defaultValue="">
                      <option value="">Select pre-registration</option>
                      {item.cases.map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.name} ({entry.id.slice(0, 8)})
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Room option">
                    <select name="room" required defaultValue="">
                      <option value="">Select room</option>
                      {item.rooms.map((room) => (
                        <option key={room.line} value={room.line}>
                          {room.label} ({price(item.currency, room.per_person)})
                        </option>
                      ))}
                    </select>
                  </Field>
                  <label>
                    <input type="checkbox" name="upgrade" /> Include the
                    selected room's optional upgrade
                  </label>
                  <Button disabled={busy}>Hold package</Button>
                </form>
              ) : (
                <p>No eligible pre-registrations match.</p>
              )}
            </section>
          )}
          {!!item.holds?.length && (
            <section className="ns-card">
              <h2>Pre-registration price snapshots</h2>
              <div className="ns-table-wrap">
                <table className="ns-table">
                  <thead>
                    <tr>
                      <th scope="col">Case</th>
                      <th scope="col">Version</th>
                      <th scope="col">Room</th>
                      <th scope="col">Price held</th>
                      <th scope="col">Hold expiry</th>
                    </tr>
                  </thead>
                  <tbody>
                    {item.holds.map((hold) => (
                      <tr key={hold.id}>
                        <td>
                          <ShortReference>{hold.case_id}</ShortReference>
                        </td>
                        <td>{hold.version}</td>
                        <td>{hold.room_label}</td>
                        <td>{price(hold.currency, hold.price)}</td>
                        <td>{new Date(hold.expires_at).toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </>
  );
}
