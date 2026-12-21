"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  Button,
  Feedback,
  Field,
  PageHeading,
  StatusBadge,
} from "../../components/admin-ui";

import {
  ListAction,
  ListFilters,
  ListIcon,
  ListPagination,
  ListSearch,
  ShortReference,
} from "../../components/list-tools";

const url = "/api/v1/auth/operations";
const statuses = ["New", "Contacted", "Qualified", "Lost", "Converted"];
const services = ["Hajj", "Umrah", "Tour", "Student"];
const transitions: Record<string, string[]> = {
  New: ["Contacted", "Lost"],
  Contacted: ["Qualified", "Lost"],
  Qualified: ["Lost", "Converted"],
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
  address?: string;
  passport_issue?: string;
  passport_expiry?: string;
  identity_on_file?: "NID" | "BIRTH";
  passport_on_file?: boolean;
  contact_name?: string;
  leads?: Row[];
  kind?: string;
  has_travellers?: boolean;
  deletable?: boolean;
};
type Listing = {
  items: Row[];
  owners: Row[];
  canCreate: boolean;
  canEdit: boolean;
  canLink: boolean;
  canDelete: boolean;
  hasNext: boolean;
};
type Panel = {
  mode: "view" | "create" | "edit";
  row?: Row;
};
type RequestFields = Record<string, string>;
const contact = (row: Row) =>
  [row.mobile, row.email].filter(Boolean).join(" · ") || "—";

export function CrmView({
  area,
  canReadLeads,
  initialLead,
}: {
  area: Area;
  canReadLeads: boolean;
  initialLead?: string;
}) {
  const leads = area === "leads";
  const singular = leads ? "Lead" : "Traveller";
  const [listing, setListing] = useState<Listing & { page: number }>();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [showFilters, setShowFilters] = useState(false);
  const [leadStatus, setLeadStatus] = useState("New");
  const [deleteRow, setDeleteRow] = useState<Row>();
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [panel, setPanel] = useState<Panel | undefined>(
    initialLead && canReadLeads ? { mode: "create" } : undefined,
  );
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [duplicates, setDuplicates] = useState<{
    entries: Row[];
    payload: RequestFields;
  }>();
  const [reuseContact, setReuseContact] = useState(false);
  const [leadQuery, setLeadQuery] = useState(initialLead ?? "");
  const [leadId, setLeadId] = useState(initialLead ?? "");
  const [draftContact, setDraftContact] = useState({
    name: "",
    mobile: "",
    email: "",
  });
  const initiallyImported = useRef(false);
  const [leadOptions, setLeadOptions] = useState<Row[]>([]);
  const pickingLead =
    !leads &&
    canReadLeads &&
    panel?.mode === "create" &&
    listing?.canCreate === true;
  const [service, setService] = useState("Hajj");
  useEffect(() => {
    const abort = new AbortController();
    fetch(
      url +
        "?" +
        new URLSearchParams({ ...filters, area, q: query, page: String(page) }),
      { signal: abort.signal, cache: "no-store" },
    )
      .then(async (response) => {
        if (!response.ok) throw new Error("These records are unavailable.");
        setListing({ ...((await response.json()) as Listing), page });
      })
      .catch(() => {
        if (!abort.signal.aborted) setError("Could not load these records.");
      });
    return () => abort.abort();
  }, [area, query, page, revision, filters]);

  useEffect(() => {
    if (!pickingLead) return;
    const abort = new AbortController();
    Promise.all(
      ["Qualified", "Converted"].map(async (status) => {
        const response = await fetch(
          url +
            "?" +
            new URLSearchParams({ area: "leads", q: leadQuery, status }),
          { signal: abort.signal, cache: "no-store" },
        );
        if (!response.ok) throw new Error();
        return ((await response.json()) as Listing).items;
      }),
    )
      .then((groups) => {
        const options = groups.flat();
        setLeadOptions(options);
        if (
          initialLead &&
          leadQuery === initialLead &&
          !initiallyImported.current
        ) {
          initiallyImported.current = true;
          const selected = options.find((item) => item.id === initialLead);
          if (selected)
            setDraftContact({
              name: selected.name,
              mobile: selected.mobile ?? "",
              email: selected.email ?? "",
            });
          else {
            setLeadId("");
            setError("This Lead is not available for Traveller intake.");
          }
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) setError("Could not load available Leads.");
      });
    return () => abort.abort();
  }, [pickingLead, leadQuery, initialLead]);

  function updateFilter(name: string, value: string) {
    setFilters((previous) => ({ ...previous, [name]: value }));
    setPage(0);
  }

  function open(next: Panel) {
    setPanel(next);
    setService(next.row?.service ?? "Hajj");
    setLeadStatus(next.row?.status ?? "New");
    setReuseContact(false);
    setDraftContact({
      name: next.row?.name ?? "",
      mobile: next.row?.mobile ?? "",
      email: next.row?.email ?? "",
    });
    setLeadId("");
    setLeadQuery("");
    setLeadOptions([]);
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
      setNotice(
        payload.operation === "DELETE"
          ? "Record deleted."
          : payload.lead
            ? "Traveller linked. Open Edit on the Lead and select Converted when ready."
            : "Saved.",
      );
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
    if (fields.lead && reuseContact) fields.leadContact = "true";
    const operation = panel.mode === "edit" ? "EDIT" : "CREATE";
    void save({
      ...fields,
      area,
      operation,
      ...(panel.row ? { id: panel.row.id } : {}),
    });
  }

  const row = panel?.row;
  const travellerForm = !leads;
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
      />
      {error && <Feedback error>{error}</Feedback>}
      {notice && <Feedback>{notice}</Feedback>}
      {panel && (panel.mode !== "create" || listing?.canCreate) && (
        <section className="ns-card">
          <h2>
            {(panel.mode === "create"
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
                  <dt>Address</dt>
                  <dd>{row.address || "-"}</dd>
                  <dt>Identity number</dt>
                  <dd>{row.identity_on_file ? "On file" : "Not provided"}</dd>
                  <dt>Passport</dt>
                  <dd>{row.passport_on_file ? "On file" : "Not provided"}</dd>
                  <dt>Passport dates</dt>
                  <dd>
                    {row.passport_issue || "-"} / {row.passport_expiry || "-"}
                  </dd>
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
              {pickingLead && (
                <>
                  <Field label="Find a Lead (optional)">
                    <input
                      type="search"
                      maxLength={80}
                      value={leadQuery}
                      onChange={(event) => {
                        setLeadQuery(event.target.value);
                        setLeadId("");
                        setReuseContact(false);
                      }}
                    />
                  </Field>
                  <Field label="Linked Lead">
                    <select
                      name="lead"
                      value={leadId}
                      onChange={(event) => {
                        setLeadId(event.target.value);
                        setReuseContact(false);
                        const selected = leadOptions.find(
                          (item) => item.id === event.target.value,
                        );
                        if (selected)
                          setDraftContact({
                            name: selected.name,
                            mobile: selected.mobile ?? "",
                            email: selected.email ?? "",
                          });
                      }}
                    >
                      <option value="">No linked Lead</option>
                      {leadOptions.map((lead) => (
                        <option key={lead.id} value={lead.id}>
                          {lead.name} ({lead.id.slice(0, 8)})
                        </option>
                      ))}
                    </select>
                  </Field>
                  {leadId && (
                    <label>
                      <input
                        type="checkbox"
                        checked={reuseContact}
                        onChange={(event) =>
                          setReuseContact(event.target.checked)
                        }
                      />{" "}
                      Use the Lead as the contact person
                    </label>
                  )}
                </>
              )}
              <Field label="Full name">
                <input
                  name="name"
                  maxLength={150}
                  value={draftContact.name}
                  onChange={(e) =>
                    setDraftContact({ ...draftContact, name: e.target.value })
                  }
                  required
                />
              </Field>
              {!reuseContact && (
                <>
                  <Field label="Mobile / WhatsApp">
                    <input
                      type="tel"
                      name="mobile"
                      maxLength={20}
                      value={draftContact.mobile}
                      onChange={(e) =>
                        setDraftContact({
                          ...draftContact,
                          mobile: e.target.value,
                        })
                      }
                    />
                  </Field>
                  <Field label="Email">
                    <input
                      type="email"
                      name="email"
                      maxLength={254}
                      value={draftContact.email}
                      onChange={(e) =>
                        setDraftContact({
                          ...draftContact,
                          email: e.target.value,
                        })
                      }
                    />
                  </Field>
                  {row?.contact_name && (
                    <p>Linked contact: {row.contact_name}</p>
                  )}
                </>
              )}
              {travellerForm ? (
                <>
                  <Field label="Date of birth (optional)">
                    <input type="date" name="dob" defaultValue={row?.dob} />
                  </Field>
                  <Field label="Address (optional)">
                    <textarea
                      name="address"
                      maxLength={300}
                      defaultValue={row?.address}
                    />
                  </Field>
                  <Field label="Identity type (optional)">
                    <select
                      name="identityType"
                      defaultValue={row?.identity_on_file ?? ""}
                    >
                      <option value="">Select type</option>
                      <option value="NID">NID</option>
                      <option value="BIRTH">Birth registration</option>
                    </select>
                  </Field>
                  <Field label="Identity number (optional)">
                    <input
                      name="identityNumber"
                      maxLength={30}
                      pattern="[A-Za-z0-9]{1,30}"
                      autoComplete="off"
                      placeholder={
                        row?.identity_on_file
                          ? "On file; leave blank to keep"
                          : undefined
                      }
                    />
                  </Field>
                  <Field label="Passport number (optional)">
                    <input
                      name="passportNumber"
                      maxLength={20}
                      pattern="[A-Za-z0-9]{1,20}"
                      autoComplete="off"
                      placeholder={
                        row?.passport_on_file
                          ? "On file; leave blank to keep"
                          : undefined
                      }
                    />
                  </Field>
                  <Field label="Passport issue date (optional)">
                    <input
                      type="date"
                      name="passportIssue"
                      defaultValue={row?.passport_issue}
                    />
                  </Field>
                  <Field label="Passport expiry date (optional)">
                    <input
                      type="date"
                      name="passportExpiry"
                      defaultValue={row?.passport_expiry}
                    />
                  </Field>
                </>
              ) : (
                <>
                  <Field label="Status">
                    <select
                      name="status"
                      value={leadStatus}
                      disabled={panel.mode === "create"}
                      onChange={(event) => setLeadStatus(event.target.value)}
                    >
                      {statuses.map((status) => (
                        <option
                          key={status}
                          disabled={
                            status !== (row?.status ?? "New") &&
                            (!(transitions[row?.status ?? ""] ?? []).includes(
                              status,
                            ) ||
                              (status === "Converted" && !row?.has_travellers))
                          }
                        >
                          {status}
                        </option>
                      ))}
                    </select>
                  </Field>
                  {panel.mode === "edit" &&
                    (leadStatus === "Lost" ||
                      (row?.status === "Lost" &&
                        leadStatus === "Contacted")) && (
                      <Field label="Reason">
                        <input
                          name="reason"
                          maxLength={250}
                          defaultValue={
                            leadStatus === row?.status ? row?.reason : undefined
                          }
                          required
                        />
                      </Field>
                    )}
                  <Field label="Interested service">
                    <select
                      name="service"
                      value={service}
                      onChange={(event) => setService(event.target.value)}
                    >
                      {services.map((item) => (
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
                    {item.name} <ShortReference>{item.id}</ShortReference>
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
        <div className="ns-list-toolbar ns-list-toolbar-end">
          <ListSearch
            label="Search name, contact or ID"
            value={query}
            onChange={(value) => {
              setQuery(value);
              setPage(0);
            }}
          />
          <ListAction
            name="filter"
            label="Filters"
            expanded={showFilters}
            controls="crm-list-filters"
            onClick={() => setShowFilters((shown) => !shown)}
          />
          {listing?.canCreate && (
            <Button onClick={() => open({ mode: "create" })}>
              <ListIcon name="add" /> New {singular}
            </Button>
          )}
        </div>
        {showFilters && (
          <ListFilters id="crm-list-filters">
            {leads ? (
              <>
                <Field label="Status">
                  <select
                    value={filters.status ?? ""}
                    onChange={(e) => updateFilter("status", e.target.value)}
                  >
                    <option value="">All statuses</option>
                    {statuses.map((value) => (
                      <option key={value}>{value}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Service">
                  <select
                    value={filters.service ?? ""}
                    onChange={(e) => updateFilter("service", e.target.value)}
                  >
                    <option value="">All services</option>
                    {services.map((value) => (
                      <option key={value}>{value}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Assigned to">
                  <select
                    value={filters.owner ?? ""}
                    onChange={(e) => updateFilter("owner", e.target.value)}
                  >
                    <option value="">All owners</option>
                    {listing?.owners.map(({ id, name }) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                </Field>
              </>
            ) : (
              <>
                <Field label="Contact method">
                  <select
                    value={filters.contact ?? ""}
                    onChange={(e) => updateFilter("contact", e.target.value)}
                  >
                    <option value="">All contacts</option>
                    <option value="email">Email</option>
                    <option value="mobile">Mobile / WhatsApp</option>
                  </select>
                </Field>
                <Field label="Lead link">
                  <select
                    value={filters.linked ?? ""}
                    onChange={(e) => updateFilter("linked", e.target.value)}
                  >
                    <option value="">Any link</option>
                    <option value="yes">Linked to lead</option>
                    <option value="no">Not linked to lead</option>
                  </select>
                </Field>
              </>
            )}
            <Field label="Sort by">
              <select
                value={filters.sort ?? ""}
                onChange={(e) => updateFilter("sort", e.target.value)}
              >
                {leads ? (
                  <>
                    <option value="">Newest first</option>
                    <option value="oldest">Oldest first</option>
                    <option value="name">Name A-Z</option>
                  </>
                ) : (
                  <>
                    <option value="">Name A-Z</option>
                    <option value="name-desc">Name Z-A</option>
                  </>
                )}
              </select>
            </Field>
            <Button
              type="button"
              onClick={() => {
                setFilters({});
                setPage(0);
              }}
            >
              Clear filters
            </Button>
          </ListFilters>
        )}
        {!listing && !error && <Feedback>Loading records…</Feedback>}
        {listing?.items.length === 0 && <p>No matching records.</p>}
        {!!listing?.items.length && (
          <div className="ns-table-wrap">
            <table className="ns-table ns-list-table">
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
                    {leads && (
                      <td>
                        <ShortReference>{item.id}</ShortReference>
                      </td>
                    )}
                    <td className="ns-list-primary">{item.name}</td>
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
                      <div className="ns-row-actions">
                        <ListAction
                          name="view"
                          label={"View " + item.name}
                          onClick={() => open({ mode: "view", row: item })}
                        />
                        {listing.canEdit && (
                          <ListAction
                            name="edit"
                            label={"Edit " + item.name}
                            onClick={() => open({ mode: "edit", row: item })}
                          />
                        )}
                        {leads &&
                          listing.canLink &&
                          ["Qualified", "Converted"].includes(
                            item.status ?? "",
                          ) && (
                            <Link
                              className="ns-list-action"
                              href={
                                "/company-erp/customers?lead=" +
                                encodeURIComponent(item.id)
                              }
                              title="Convert to Traveller"
                              aria-label={"Convert to Traveller: " + item.name}
                            >
                              <ListIcon name="add" />
                            </Link>
                          )}
                        <ListAction
                          name="delete"
                          label={"Delete " + item.name}
                          unavailable={
                            !listing.canDelete
                              ? "Not licensed"
                              : !item.deletable
                                ? "Linked business records must be preserved"
                                : busy
                                  ? "Operation in progress"
                                  : undefined
                          }
                          onClick={() => {
                            setDeleteRow(item);
                            deleteDialog.current?.showModal();
                          }}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {listing && (
          <ListPagination
            page={listing.page}
            hasNext={listing.hasNext && listing.page < 999}
            count={listing.items.length}
            onChange={setPage}
          />
        )}
      </section>
      <dialog
        ref={deleteDialog}
        aria-labelledby="crm-delete-title"
        className="ns-dialog"
      >
        <h2 id="crm-delete-title">Delete {singular}?</h2>
        <p>
          {deleteRow?.name} will be removed from this list. Linked business
          records cannot be deleted.
        </p>
        <form method="dialog">
          <Button autoFocus>Cancel</Button>
          <Button
            onClick={() => {
              if (deleteRow)
                void save({ area, operation: "DELETE", id: deleteRow.id });
            }}
          >
            Delete
          </Button>
        </form>
      </dialog>
    </div>
  );
}
