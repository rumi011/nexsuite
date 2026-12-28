"use client";

import { useEffect, useState } from "react";
import {
  Feedback,
  Field,
  PageHeading,
  StatusBadge,
} from "../../components/admin-ui";
import { ListSearch } from "../../components/list-tools";

import Link from "next/link";
import { packageRequest as request } from "./hajj-package-request";
import { packageImageUrl, price, type Listing } from "./hajj-package-model";

export const packagePath = "/company-erp/hajj-packages";

export function HajjPackagesView() {
  const [listing, setListing] = useState<Listing>();
  const [q, setQ] = useState("");
  const [year, setYear] = useState("");
  const [status, setStatus] = useState("");
  const [sort, setSort] = useState("recent");
  const [page, setPage] = useState(0);
  const [error, setError] = useState("");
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
  }, [q, year, status, sort, page]);
  return (
    <div className="ns-feature-page">
      <PageHeading
        parent="Hajj Management"
        title="Hajj Packages & Costing"
        description=""
        action={
          listing?.canCreate ? (
            <Link className="ns-button" href={packagePath + "/new"}>
              New package
            </Link>
          ) : null
        }
      />
      {error && <Feedback error>{error}</Feedback>}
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
      {!listing && !error && <Feedback>Loading packages…</Feedback>}
      {listing?.items.length === 0 && <p>No Hajj packages match.</p>}
      {!!listing?.items.length && (
        <>
          <ul className="ns-package-grid">
            {listing.items.map((item) => (
              <li key={item.id} className="ns-package-card">
                {item.has_image ? (
                  <div className="ns-package-cover-media">
                    <img
                      className="ns-package-cover-img"
                      src={packageImageUrl(item.id, item.version)}
                      alt={item.name}
                    />
                  </div>
                ) : (
                  <div className="ns-package-cover" aria-hidden="true">
                    <span>{item.year} Hajj</span>
                  </div>
                )}
                <div className="ns-package-card-content">
                  <div className="ns-package-card-meta">
                    <span>
                      {item.year} Hajj · {item.tier}
                    </span>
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
                    <Link
                      className="ns-button"
                      href={packagePath + "/" + item.id}
                    >
                      View Details
                    </Link>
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
    </div>
  );
}
