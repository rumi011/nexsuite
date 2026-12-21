"use client";

import { useEffect, useRef, useState } from "react";
import {
  Button,
  Feedback,
  Field,
  PageHeading,
  StatusBadge,
} from "../../components/admin-ui";
import { ListSearch } from "../../components/list-tools";

import { PackageDetails } from "./hajj-package-details";
import { PackageForm } from "./hajj-package-form";
import { price, type Listing, type Detail } from "./hajj-package-model";

const endpoint = "/api/v1/auth/hajj-packages";

async function request<T>(
  query: Record<string, string> = {},
  body?: object,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(endpoint + "?" + new URLSearchParams(query), {
    ...(signal ? { signal } : {}),
    cache: "no-store",
    ...(body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  const result = await response.json();
  if (!response.ok)
    throw new Error(
      typeof result.message === "string"
        ? result.message
        : "Hajj packages are unavailable.",
    );
  return result as T;
}

export function HajjPackagesView() {
  const [listing, setListing] = useState<Listing>();
  const [detail, setDetail] = useState<Detail>();
  const [selected, setSelected] = useState("");
  const [editing, setEditing] = useState<"create" | "revise" | null>(null);
  const [caseSearch, setCaseSearch] = useState("");
  const [q, setQ] = useState("");
  const [year, setYear] = useState("");
  const [status, setStatus] = useState("");
  const [sort, setSort] = useState("recent");
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const abort = new AbortController();
    request<Omit<Listing, "page">>(
      { q, year, status, sort, page: String(page) },
      undefined,
      abort.signal,
    )
      .then((result) => setListing({ ...result, page }))
      .catch((failure: Error) => {
        if (!abort.signal.aborted) setError(failure.message);
      });
    return () => abort.abort();
  }, [q, year, status, sort, page, revision]);
  useEffect(() => {
    if (!selected) return;
    const abort = new AbortController();
    request<Detail>({ id: selected, caseSearch }, undefined, abort.signal)
      .then(setDetail)
      .catch((failure: Error) => {
        if (!abort.signal.aborted) setError(failure.message);
      });
    return () => abort.abort();
  }, [selected, caseSearch, revision]);
  async function save(body: object) {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const result = await request<{ id: string }>(
        {},
        selected ? { id: selected, ...body } : body,
      );
      setEditing(null);
      setSelected(result.id);
      setRevision((n) => n + 1);
      setNotice("Package change saved.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Unable to save.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="ns-feature-page">
      <PageHeading
        parent="Hajj Management"
        title="Hajj Packages & Costing"
        description="Plan seasonal packages, room prices and provisional seat availability."
        action={
          listing?.canCreate ? (
            <Button
              onClick={() => {
                setSelected("");
                setDetail(undefined);
                setEditing("create");
              }}
            >
              New package
            </Button>
          ) : null
        }
      />
      {error && <Feedback error>{error}</Feedback>}
      {notice && <Feedback>{notice}</Feedback>}
      {!editing && (
        <div className="ns-package-filters">
          <Field label="Hajj year">
            <select
              value={year}
              onChange={(event) => {
                setYear(event.target.value);
                setPage(0);
              }}
            >
              <option value="">All years</option>
              {listing?.seasons.map((season) => (
                <option key={season.year}>{season.year}</option>
              ))}
            </select>
          </Field>
          <Field label="Status">
            <select
              value={status}
              onChange={(event) => {
                setStatus(event.target.value);
                setPage(0);
              }}
            >
              <option value="">All statuses</option>
              {["Draft", "Active", "Fully booked", "Closed"].map((state) => (
                <option key={state}>{state}</option>
              ))}
            </select>
          </Field>
          <Field label="Sort by">
            <select
              value={sort}
              onChange={(event) => {
                setSort(event.target.value);
                setPage(0);
              }}
            >
              <option value="recent">Latest</option>
              <option value="name">Name A-Z</option>
              <option value="price">Starting price</option>
            </select>
          </Field>
          <ListSearch
            label="Search package names"
            value={q}
            onChange={(value) => {
              setQ(value);
              setPage(0);
            }}
          />
        </div>
      )}
      {!editing && !listing && !error && <Feedback>Loading packages…</Feedback>}
      {!editing && listing?.items.length === 0 && (
        <p>No Hajj packages match.</p>
      )}
      {!editing && !!listing?.items.length && (
        <>
          <ul className="ns-package-grid">
            {listing.items.map((item) => (
              <li key={item.id} className="ns-package-card">
                <div className="ns-package-cover" aria-hidden="true">
                  <span>{item.year} Hajj</span>
                </div>
                <div className="ns-package-card-content">
                  <div className="ns-package-card-meta">
                    <span>{item.tier}</span>
                    <StatusBadge state={item.status} />
                  </div>
                  <h2>{item.name}</h2>
                  <p>
                    {item.duration} estimated days · {item.available} of{" "}
                    {item.capacity} seats available
                  </p>
                  <div className="ns-package-card-footer">
                    <span>
                      <strong>{price(item.currency, item.starting)}</strong>
                      <small>Starting per person</small>
                    </span>
                    <Button
                      onClick={() => {
                        setCaseSearch("");
                        setDetail(undefined);
                        setSelected(item.id);
                        setRevision((n) => n + 1);
                        panel.current?.scrollIntoView({ block: "start" });
                      }}
                    >
                      View Details
                    </Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
          <nav aria-label="Package pages" className="ns-list-pagination">
            <button
              disabled={!listing.page}
              onClick={() => setPage(listing.page - 1)}
            >
              Previous
            </button>
            <span>Page {listing.page + 1}</span>
            <button
              disabled={!listing.hasNext || listing.page >= 999}
              onClick={() => setPage(listing.page + 1)}
            >
              Next
            </button>
          </nav>
        </>
      )}
      <div ref={panel}>
        {editing === "create" && (
          <PackageForm
            seasons={listing?.seasons ?? []}
            busy={busy}
            onSave={(body) => void save(body)}
            onCancel={() => setEditing(null)}
          />
        )}
        {editing === "revise" && detail && (
          <PackageForm
            seasons={listing?.seasons ?? []}
            current={detail}
            busy={busy}
            onSave={(body) => void save(body)}
            onCancel={() => setEditing(null)}
          />
        )}
        {!editing && selected && !detail && !error && (
          <Feedback>Loading package details…</Feedback>
        )}
        {!editing && detail && (
          <PackageDetails
            item={detail}
            busy={busy}
            onSave={(body) => void save(body)}
            onRevise={() => setEditing("revise")}
            onSearch={setCaseSearch}
          />
        )}
      </div>
    </div>
  );
}
