"use client";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import {
  Button,
  Feedback,
  Field,
  PageHeading,
  StatusBadge,
} from "../../components/admin-ui";

const url = "/api/v1/auth/operations";
const transitions: Record<string, string[]> = {
  New: ["Contacted", "Lost"],
  Contacted: ["Qualified", "Lost"],
  Qualified: ["Lost"],
  Lost: ["Contacted"],
};
type Area = "leads" | "travellers";
type Row = {
  id: string;
  name: string;
  mobile?: string;
  email?: string;
  service?: string;
  status?: string;
  owner?: string;
  owner_id?: string;
  created_at?: string;
  requirement?: string;
  travellers?: number;
  source?: string;
  notes?: string;
  reason?: string;
  dob?: string;
  nationality?: string;
  leads?: Row[];
  kind?: string;
};
type Listing = {
  items: Row[];
  owners: Row[];
  canCreate: boolean;
  canEdit: boolean;
  canLink: boolean;
};
type Panel = {
  mode: "view" | "create" | "edit" | "status" | "link";
  row?: Row;
};
type RequestFields = Record<string, string>;
const contact = (row: Row) =>
  [row.mobile, row.email].filter(Boolean).join(" · ") || "—";

export function CrmView({
  area,
  canOpenTravellers,
  legacyCustomers,
}: {
  area: Area;
  canOpenTravellers: boolean;
  legacyCustomers: boolean;
}) {
  const leads = area === "leads";
  const singular = leads ? "Lead" : "Traveller";
  const [listing, setListing] = useState<Listing>();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [panel, setPanel] = useState<Panel>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [duplicates, setDuplicates] = useState<{
    entries: Row[];
    payload: RequestFields;
  }>();
  const [reuseContact, setReuseContact] = useState(false);
  const [service, setService] = useState("Hajj");
  useEffect(() => {
    const abort = new AbortController();
    fetch(
      url + "?" + new URLSearchParams({ area, q: query, page: String(page) }),
      { signal: abort.signal, cache: "no-store" },
    )
      .then(async (response) => {
        if (!response.ok) throw new Error("These records are unavailable.");
        setListing(await response.json());
      })
      .catch(() => {
        if (!abort.signal.aborted) setError("Could not load these records.");
      });
    return () => abort.abort();
  }, [area, query, page, revision]);

  function open(next: Panel) {
    setPanel(next);
    setService(next.row?.service ?? "Hajj");
    setReuseContact(false);
    setDuplicates(undefined);
    setNotice("");
    setError("");
  }

  async function save(payload: RequestFields) {
    setError("");
    setBusy(true);
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await response.json();
      if (!response.ok)
        throw new Error(
          typeof body.message === "string" ? body.message : "Unable to save.",
        );
      if (body.matches?.length) {
        setDuplicates({ entries: body.matches, payload });
        return;
      }
      setPanel(undefined);
      setDuplicates(undefined);
      setRevision((n) => n + 1);
      setNotice("Saved.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Unable to save.");
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!panel) return;
    const fields = Object.fromEntries(
      new FormData(event.currentTarget),
    ) as RequestFields;
    if (panel.mode === "link" && panel.row) {
      void save({
        ...fields,
        area: "travellers",
        operation: "CREATE",
        lead: panel.row.id,
        contactTravels: String(reuseContact),
      });
      return;
    }
    const operation =
      panel.mode === "edit"
        ? "EDIT"
        : panel.mode === "status"
          ? "STATUS"
          : "CREATE";
    void save({
      ...fields,
      area,
      operation,
      ...(panel.row ? { id: panel.row.id } : {}),
    });
  }

  const row = panel?.row;
  const travellerForm = !leads || panel?.mode === "link";
  return (
    <div className="ns-feature-page">
      <PageHeading
        parent="Customers & Sales"
        title={leads ? "Leads" : "Travellers"}
        description={
          leads
            ? "Register and qualify enquiries."
            : "Find people and link them to enquiries before booking."
        }
        action={
          listing?.canCreate ? (
            <Button onClick={() => open({ mode: "create" })}>
              New {singular}
            </Button>
          ) : null
        }
      />
      {!leads && legacyCustomers && (
        <p>
          <Link href="/operations">Open customer records</Link>
        </p>
      )}
      {error && <Feedback error>{error}</Feedback>}
      {notice && <Feedback>{notice}</Feedback>}
      {panel && (
        <section className="ns-card">
          <h2>
            {panel.mode === "link"
              ? "Add Traveller from lead"
              : panel.mode === "status"
                ? "Change lead status"
                : (panel.mode === "create"
                    ? "New"
                    : panel.mode === "edit"
                      ? "Edit"
                      : "View") +
                  " " +
                  singular}
          </h2>
          {panel.mode === "view" && row ? (
            <dl>
              <dt>Reference</dt>
              <dd>{row.id}</dd>
              <dt>Name</dt>
              <dd>{row.name}</dd>
              <dt>Contact</dt>
              <dd>{contact(row)}</dd>
              {leads ? (
                <>
                  <dt>Requirement</dt>
                  <dd>{row.requirement}</dd>
                  <dt>Source</dt>
                  <dd>{row.source}</dd>
                  <dt>Notes</dt>
                  <dd>{row.notes || "—"}</dd>
                  <dt>Status reason</dt>
                  <dd>{row.reason || "—"}</dd>
                </>
              ) : (
                <>
                  <dt>Date of birth</dt>
                  <dd>{row.dob || "—"}</dd>
                  <dt>Nationality</dt>
                  <dd>{row.nationality || "—"}</dd>
                  <dt>Lead contacts</dt>
                  <dd>
                    {row.leads
                      ?.map((lead) => lead.name + " (" + contact(lead) + ")")
                      .join(", ") || "—"}
                  </dd>
                </>
              )}
            </dl>
          ) : (
            <form
              className="ns-registry-form"
              onSubmit={submit}
              key={panel.mode + (row?.id ?? "")}
            >
              {panel.mode === "status" ? (
                <>
                  <Field label="Status">
                    <select name="status" required>
                      {(transitions[row?.status ?? ""] ?? []).map((status) => (
                        <option key={status}>{status}</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Reason (required for Lost or reopening)">
                    <input name="reason" maxLength={250} />
                  </Field>
                </>
              ) : (
                <>
                  {panel.mode === "link" && (
                    <label>
                      <input
                        type="checkbox"
                        checked={reuseContact}
                        onChange={(event) =>
                          setReuseContact(event.target.checked)
                        }
                      />{" "}
                      The lead contact is travelling
                    </label>
                  )}
                  {(!reuseContact || panel.mode !== "link") && (
                    <>
                      <Field label="Name">
                        <input
                          name="name"
                          maxLength={150}
                          defaultValue={panel.mode === "edit" ? row?.name : ""}
                          required
                        />
                      </Field>
                      <Field label="Mobile / WhatsApp">
                        <input
                          name="mobile"
                          type="tel"
                          maxLength={20}
                          defaultValue={
                            panel.mode === "edit" ? row?.mobile : ""
                          }
                        />
                      </Field>
                      <Field label="Email">
                        <input
                          name="email"
                          type="email"
                          maxLength={254}
                          defaultValue={panel.mode === "edit" ? row?.email : ""}
                        />
                      </Field>
                    </>
                  )}
                  {travellerForm ? (
                    <>
                      <Field label="Date of birth (optional)">
                        <input
                          type="date"
                          name="dob"
                          defaultValue={panel.mode === "edit" ? row?.dob : ""}
                        />
                      </Field>
                      <Field label="Nationality (optional, two-letter country code)">
                        <input
                          name="nationality"
                          maxLength={2}
                          pattern="[A-Z]{2}"
                          defaultValue={
                            panel.mode === "edit" ? row?.nationality : ""
                          }
                        />
                      </Field>
                    </>
                  ) : (
                    <>
                      <Field label="Interested service">
                        <select
                          name="service"
                          value={service}
                          onChange={(event) => setService(event.target.value)}
                        >
                          {["Hajj", "Umrah", "Tour", "Student"].map((item) => (
                            <option key={item}>{item}</option>
                          ))}
                        </select>
                      </Field>
                      <Field label="Requirement">
                        <textarea
                          name="requirement"
                          maxLength={500}
                          defaultValue={row?.requirement}
                          required
                        />
                      </Field>
                      {service !== "Student" && (
                        <Field label="Traveller count (optional)">
                          <input
                            name="travellers"
                            type="number"
                            min="1"
                            max="999999999"
                            defaultValue={row?.travellers}
                          />
                        </Field>
                      )}
                      <Field label="Lead source">
                        <select
                          name="source"
                          defaultValue={row?.source ?? ""}
                          required
                        >
                          <option value="">Select source</option>
                          {[
                            "Walk-in",
                            "Referral",
                            "Web",
                            "Social",
                            "Phone",
                            "Other",
                          ].map((item) => (
                            <option key={item}>{item}</option>
                          ))}
                        </select>
                      </Field>
                      <Field label="Assigned to">
                        <select name="owner" defaultValue={row?.owner_id ?? ""}>
                          <option value="">Me (default)</option>
                          {listing?.owners.map((owner) => (
                            <option key={owner.id} value={owner.id}>
                              {owner.name}
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Field label="Notes">
                        <textarea
                          name="notes"
                          maxLength={500}
                          defaultValue={row?.notes}
                        />
                      </Field>
                    </>
                  )}
                </>
              )}
              <Button disabled={busy}>Save</Button>
            </form>
          )}
          <Button
            type="button"
            onClick={() => {
              setPanel(undefined);
              setDuplicates(undefined);
              setError("");
            }}
          >
            Close
          </Button>
          {duplicates && (
            <div>
              <h3>Possible existing matches</h3>
              <ul>
                {duplicates.entries.map((item) => (
                  <li key={item.id}>
                    {item.name} · {item.kind} · {item.id}
                    {duplicates.payload.area === "travellers" && (
                      <Button
                        disabled={busy}
                        onClick={() =>
                          void save({ ...duplicates.payload, id: item.id })
                        }
                      >
                        Use existing person
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
              {duplicates.payload.area === "leads" && (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void save({
                      ...duplicates.payload,
                      reason: String(
                        new FormData(event.currentTarget).get("reason"),
                      ),
                    });
                  }}
                >
                  <Field label="Reason to create a separate lead">
                    <input name="reason" maxLength={250} required />
                  </Field>
                  <Button disabled={busy}>Save separate lead</Button>
                </form>
              )}
            </div>
          )}
        </section>
      )}
      <section className="ns-card">
        <Field label="Search name, contact or ID">
          <input
            type="search"
            maxLength={80}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(0);
            }}
          />
        </Field>
        {!listing && !error && <Feedback>Loading records…</Feedback>}
        {listing?.items.length === 0 && <p>No matching records.</p>}
        {!!listing?.items.length && (
          <div className="ns-table-wrap">
            <table className="ns-table">
              <thead>
                <tr>
                  {(leads
                    ? [
                        "ID",
                        "Name",
                        "Contact",
                        "Service",
                        "Status",
                        "Assigned to",
                        "Created date",
                        "Actions",
                      ]
                    : ["Name", "Contact", "Linked leads / contacts", "Actions"]
                  ).map((label) => (
                    <th key={label} scope="col">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {listing.items.map((item) => (
                  <tr key={item.id}>
                    {leads && <td>{item.id}</td>}
                    <td>{item.name}</td>
                    <td>{contact(item)}</td>
                    {leads ? (
                      <>
                        <td>{item.service}</td>
                        <td>
                          <StatusBadge state={item.status ?? "New"} />
                        </td>
                        <td>{item.owner}</td>
                        <td>{item.created_at?.slice(0, 10)}</td>
                      </>
                    ) : (
                      <td>
                        {item.leads
                          ?.map(
                            (lead) => lead.name + " (" + contact(lead) + ")",
                          )
                          .join(", ") || "—"}
                      </td>
                    )}
                    <td>
                      <Button onClick={() => open({ mode: "view", row: item })}>
                        View
                      </Button>
                      {listing.canEdit && (
                        <Button
                          onClick={() => open({ mode: "edit", row: item })}
                        >
                          Edit
                        </Button>
                      )}
                      {leads && listing.canEdit && (
                        <Button
                          onClick={() => open({ mode: "status", row: item })}
                        >
                          Change status
                        </Button>
                      )}
                      {leads &&
                        item.status === "Qualified" &&
                        listing.canLink && (
                          <Button
                            onClick={() => open({ mode: "link", row: item })}
                          >
                            Add Traveller
                          </Button>
                        )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {page > 0 && (
          <Button onClick={() => setPage(page - 1)}>Previous</Button>
        )}
        {listing?.items.length === 25 && (
          <Button onClick={() => setPage(page + 1)}>Next</Button>
        )}
        {leads && canOpenTravellers && (
          <p>
            <Link href="/company-erp/customers">Open Travellers</Link>
          </p>
        )}
      </section>
    </div>
  );
}
