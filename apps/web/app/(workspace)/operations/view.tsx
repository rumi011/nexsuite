"use client";
import { useEffect, useState, type FormEvent } from "react";
import {
  ListPagination,
  ListSearch,
  ShortReference,
} from "../../components/list-tools";
import type { OperationArea } from "../../components/company-menu";
import {
  Button,
  Feedback,
  Field,
  PageHeading,
  StatusBadge,
} from "../../components/admin-ui";

const labels = {
  branches: "Branches",
  customers: "Customers",
  hajj: "Hajj",
  umrah: "Umrah",
  travel: "Travel",
};
type Area = OperationArea;
type Row = {
  id: string;
  name?: string;
  person_id?: string;
  kind?: string;
  code?: string;
  address?: string;
  customer?: string;
  participant?: string;
  branch?: string;
  owner?: string;
  milestone?: string;
  requested_on?: string;
  departure?: string;
  arrival?: string;
  hajj_year?: number;
};
type Listing = {
  items: Row[];
  owners: Row[];
  seasons: number[];
  writable: boolean;
  hasNext: boolean;
};
const endpoint = "/api/v1/auth/operations";
async function listing(
  area: Area,
  q: string,
  page: number,
  signal: AbortSignal,
): Promise<Listing> {
  const result = await fetch(
    endpoint + "?" + new URLSearchParams({ area, q, page: String(page) }),
    { signal, cache: "no-store" },
  );
  if (!result.ok)
    throw new Error("These records are unavailable for your company.");
  return result.json();
}
function DateField({
  name,
  label,
  required = false,
}: {
  name: string;
  label: string;
  required?: boolean;
}) {
  return (
    <Field label={label}>
      <input type="date" name={name} required={required} />
    </Field>
  );
}

export function OperationsView({
  initialArea,
  title,
  parent,
}: { initialArea?: Area; title?: string; parent?: string } = {}) {
  const [allowed, setAllowed] = useState<Area[] | null>(null);
  const [area, setArea] = useState<Area>(initialArea ?? "customers");
  const [search, setSearch] = useState("");
  const [customerSearch, setCustomerSearch] = useState("");
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<(Listing & { page: number }) | null>(null);
  const [branches, setBranches] = useState<Row[]>([]);
  const [customers, setCustomers] = useState<Row[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [customer, setCustomer] = useState("");
  const [kind, setKind] = useState("Individual");
  const cases = area !== "branches" && area !== "customers";
  useEffect(() => {
    const abort = new AbortController();
    fetch(endpoint + "?area=capabilities", {
      signal: abort.signal,
      cache: "no-store",
    })
      .then(async (r) => {
        if (!r.ok) throw new Error();
        const areas: Area[] = await r.json();
        setAllowed(areas);
        setArea(
          initialArea ??
            (areas.includes("customers")
              ? "customers"
              : (areas[0] ?? "customers")),
        );
      })
      .catch(() => {
        if (!abort.signal.aborted)
          setError("Access to company operations could not be verified.");
      });
    return () => abort.abort();
  }, [initialArea]);
  useEffect(() => {
    if (!allowed?.includes(area)) return;
    const abort = new AbortController();
    listing(area, search, page, abort.signal)
      .then((result) => setData({ ...result, page }))
      .catch((failure: Error) => {
        if (!abort.signal.aborted) setError(failure.message);
      });
    return () => abort.abort();
  }, [area, search, page, revision, allowed]);
  useEffect(() => {
    if (!allowed) return;
    const abort = new AbortController();
    setCustomers([]);
    if (allowed.includes("customers"))
      listing("customers", customerSearch, 0, abort.signal)
        .then((r) => setCustomers(r.items))
        .catch(() => {});
    if (allowed.includes("branches"))
      listing("branches", "", 0, abort.signal)
        .then((r) => setBranches(r.items))
        .catch(() => {});
    return () => abort.abort();
  }, [allowed, revision, customerSearch]);
  async function submit(event: FormEvent<HTMLFormElement>, operation: string) {
    event.preventDefault();
    const form = event.currentTarget;
    const submitter = (event.nativeEvent as SubmitEvent)
      .submitter as HTMLButtonElement | null;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...Object.fromEntries(new FormData(form)),
          area,
          operation: submitter?.value || operation,
        }),
      });
      const body = await res.json();
      if (!res.ok)
        throw new Error(
          typeof body.message === "string" ? body.message : "Unable to save.",
        );
      form.reset();
      setCustomer("");
      setKind("Individual");
      setRevision((value) => value + 1);
      setNotice(
        body.id ? "Saved. Reference: " + body.id : "Hajj season saved.",
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Unable to save.");
    } finally {
      setBusy(false);
    }
  }
  const owners = data?.owners ?? [];
  const people = customers.filter((entry) => entry.kind === "Individual");
  const selected = customers.find((entry) => entry.id === customer);
  return (
    <div className="ns-feature-page">
      <PageHeading
        parent={parent ?? "Company"}
        title={title ?? "Service operations"}
        description="Register customers and manage Hajj, Umrah, and Travel cases before booking confirmation."
      />
      <p>
        Booking confirmation, invoices, payments and advances are unavailable.
      </p>
      {error && <Feedback error>{error}</Feedback>}
      {notice && <Feedback>{notice}</Feedback>}
      {!allowed && !error && <Feedback>Checking access…</Feedback>}
      {(allowed?.length === 0 ||
        (initialArea && allowed && !allowed.includes(initialArea))) && (
        <p>No service operations are licensed for your company.</p>
      )}
      {allowed?.includes(area) && (
        <>
          {!initialArea && (
            <Field label="Workspace">
              <select
                value={area}
                onChange={(event) => {
                  setArea(event.target.value as Area);
                  setPage(0);
                  setSearch("");
                  setData(null);
                  setCustomer("");
                  setError("");
                  setNotice("");
                }}
              >
                {allowed.map((item) => (
                  <option key={item} value={item}>
                    {labels[item]}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <section className="ns-card">
            <h2>{labels[area]}</h2>
            <div className="ns-list-toolbar">
              <ListSearch
                label={
                  cases
                    ? "Search case reference or name"
                    : "Search name or reference"
                }
                value={search}
                onChange={(value) => {
                  setSearch(value);
                  setPage(0);
                }}
              />
            </div>
            {!data && !error && <Feedback>Loading records…</Feedback>}
            {data && data.items.length === 0 && <p>No matching records.</p>}
            {data && data.items.length > 0 && (
              <div className="ns-table-wrap">
                <table className="ns-table ns-list-table">
                  <thead>
                    <tr>
                      <th scope="col">{cases ? "Case" : "Name"}</th>
                      <th scope="col">
                        {cases ? "Participant" : "Type or code"}
                      </th>
                      <th scope="col">{cases ? "Status" : "Reference"}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((row) => (
                      <tr key={row.id}>
                        <td>
                          {row.name ?? row.customer}
                          {cases && (
                            <>
                              <br />
                              <ShortReference>{row.id}</ShortReference>
                            </>
                          )}
                        </td>
                        <td>{row.participant ?? row.kind ?? row.code}</td>
                        <td>
                          {cases ? (
                            <>
                              <StatusBadge state="Draft" />{" "}
                              {row.milestone !== "Draft" && row.milestone}
                              {data.writable &&
                                row.milestone === "Draft" &&
                                ((area === "hajj" && row.hajj_year) ||
                                  area === "umrah") && (
                                  <form
                                    onSubmit={(event) =>
                                      void submit(event, "REGISTER")
                                    }
                                  >
                                    <input
                                      type="hidden"
                                      name="id"
                                      value={row.id}
                                    />
                                    <Button disabled={busy}>
                                      {area === "hajj"
                                        ? "Pre-register"
                                        : "Register"}
                                    </Button>
                                  </form>
                                )}
                              <br />
                              {row.requested_on} · {row.branch} · {row.owner}
                            </>
                          ) : (
                            <ShortReference>{row.id}</ShortReference>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {data && (
              <ListPagination
                page={data.page}
                hasNext={data.hasNext && data.page < 999}
                count={data.items.length}
                onChange={setPage}
              />
            )}
          </section>
          {data?.writable && (
            <section className="ns-card">
              <h2>
                {area === "branches"
                  ? "Set up branch"
                  : area === "customers"
                    ? "Register customer"
                    : "Create case"}
              </h2>
              {(cases || area === "customers") && (
                <Field label="Find existing customer or person">
                  <input
                    maxLength={80}
                    value={customerSearch}
                    onChange={(event) => {
                      setCustomerSearch(event.target.value);
                      setCustomer("");
                    }}
                  />
                </Field>
              )}
              <form
                key={area}
                className="ns-registry-form"
                onSubmit={(event) =>
                  void submit(
                    event,
                    area === "branches"
                      ? "BRANCH"
                      : area === "customers"
                        ? "CUSTOMER"
                        : "CASE",
                  )
                }
              >
                {!cases && (
                  <Field
                    label={area === "branches" ? "Branch name" : "Legal name"}
                  >
                    <input
                      name="name"
                      maxLength={area === "branches" ? 100 : 150}
                      required
                    />
                  </Field>
                )}
                {area === "branches" && (
                  <>
                    <Field label="Branch code">
                      <input name="code" maxLength={20} required />
                    </Field>
                    <Field label="Branch address">
                      <input name="address" maxLength={300} required />
                    </Field>
                  </>
                )}
                {area === "customers" && (
                  <>
                    <Field label="Customer type">
                      <select
                        name="kind"
                        value={kind}
                        onChange={(event) => setKind(event.target.value)}
                      >
                        <option>Individual</option>
                        <option>Corporate</option>
                      </select>
                    </Field>
                    <Field label="Mobile">
                      <input name="mobile" type="tel" maxLength={20} />
                    </Field>
                    <Field label="Email">
                      <input name="email" type="email" maxLength={254} />
                    </Field>
                    {kind === "Individual" ? (
                      <DateField name="dob" label="Date of birth" />
                    ) : (
                      <Field label="Existing contact person">
                        <select name="person" required>
                          <option value="">Select a person</option>
                          {people.map((row) => (
                            <option key={row.id} value={row.person_id}>
                              {row.name}
                            </option>
                          ))}
                        </select>
                      </Field>
                    )}
                  </>
                )}
                {area !== "customers" && (
                  <Field label={cases ? "Owner" : "Manager (optional)"}>
                    <select name="owner" required={cases}>
                      <option value="">Select an active company user</option>
                      {owners.map((row) => (
                        <option key={row.id} value={row.id}>
                          {row.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                {cases && (
                  <>
                    <Field label="Customer and billed party">
                      <select
                        name="customer"
                        value={customer}
                        onChange={(event) => setCustomer(event.target.value)}
                        required
                      >
                        <option value="">Select a customer</option>
                        {customers.map((row) => (
                          <option key={row.id} value={row.id}>
                            {row.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Primary participant">
                      <select name="person" required>
                        <option value="">Select a person</option>
                        {selected?.kind === "Corporate" && (
                          <option value={selected.person_id}>
                            {selected.name} contact
                          </option>
                        )}
                        {people.map((row) => (
                          <option key={row.id} value={row.person_id}>
                            {row.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Branch">
                      <select name="branch" required>
                        <option value="">Select an active branch</option>
                        {branches.map((row) => (
                          <option key={row.id} value={row.id}>
                            {row.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <DateField
                      name="date"
                      label="Request or registration date"
                      required
                    />
                    {area === "hajj" && (
                      <Field label="Hajj season">
                        <select name="year">
                          <option value="">Select a season</option>
                          {data.seasons.map((year) => (
                            <option key={year}>{year}</option>
                          ))}
                        </select>
                      </Field>
                    )}
                    {area !== "hajj" && (
                      <>
                        <DateField
                          name="departure"
                          label="Planned departure"
                          required={area === "umrah"}
                        />
                        <DateField
                          name="arrival"
                          label="Planned return"
                          required={area === "umrah"}
                        />
                      </>
                    )}
                  </>
                )}
                <Button disabled={busy}>{cases ? "Save draft" : "Save"}</Button>
                {(area === "hajj" || area === "umrah") && (
                  <Button value="REGISTER" disabled={busy}>
                    {area === "hajj" ? "Pre-register Hajj" : "Register Umrah"}
                  </Button>
                )}
              </form>
              {area === "hajj" && (
                <form
                  className="ns-registry-form"
                  onSubmit={(event) => void submit(event, "SEASON")}
                >
                  <Field label="Approved Hajj season year">
                    <input
                      name="year"
                      inputMode="numeric"
                      pattern="[0-9]{4}"
                      required
                    />
                  </Field>
                  <DateField name="start" label="Season start" required />
                  <DateField name="end" label="Season end" required />
                  <Button disabled={busy}>Add season</Button>
                </form>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
