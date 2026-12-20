"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { Button, Feedback, Field } from "./admin-ui";

type Company = { id: string; display_name: string; code?: string };
type Results =
  | { state: "loading" | "error" }
  | { state: "ready"; companies: Company[]; more: boolean };

export function CompanyPicker({
  value,
  busy,
  onChange,
}: {
  value: string;
  busy: boolean;
  onChange: (company: string) => void;
}) {
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(0);
  const [results, setResults] = useState<Results>({ state: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ q: filter, page: String(page) });
    void fetch("/api/v1/auth/companies?" + params, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!controller.signal.aborted)
          setResults({
            state: "ready",
            companies: data.items,
            more: data.more,
          });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResults({ state: "error" });
      });
    return () => controller.abort();
  }, [filter, page]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = String(
      new FormData(event.currentTarget).get("search") ?? "",
    ).trim();
    if (next === filter && page === 0) return;
    onChange("");
    setResults({ state: "loading" });
    setFilter(next);
    setPage(0);
  }
  function changePage(next: number) {
    onChange("");
    setResults({ state: "loading" });
    setPage(next);
  }
  const options = results.state === "ready" ? results.companies : [];
  return (
    <section
      className="ns-card ns-company-picker"
      aria-labelledby="company-context"
    >
      <h2 id="company-context">Company context</h2>
      <div className="ns-picker-controls">
        <form onSubmit={submit} className="ns-company-search">
          <Field label="Find a company">
            <input
              type="search"
              name="search"
              maxLength={80}
              placeholder="Name or code"
              disabled={busy}
            />
          </Field>
          <Button className="ns-secondary" disabled={busy}>
            Search
          </Button>
        </form>
        <Field label="Company">
          <select
            value={value}
            disabled={busy || !options.length}
            onChange={(event) => onChange(event.target.value)}
          >
            <option value="">Select a company</option>
            {options.map((item) => (
              <option key={item.id} value={item.id}>
                {item.display_name}
                {item.code ? " (" + item.code + ")" : ""}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {results.state === "loading" && <Feedback>Loading companies…</Feedback>}
      {results.state === "error" && (
        <Feedback error>
          Company search is unavailable. Reload the page to retry.
        </Feedback>
      )}
      {results.state === "ready" && !options.length && (
        <p>
          No companies found. Try another search or open{" "}
          <Link href="/companies">Companies</Link>.
        </p>
      )}
      {results.state === "ready" && (page > 0 || results.more) && (
        <nav className="ns-pagination" aria-label="Company results">
          <Button
            className="ns-secondary"
            disabled={busy || page === 0}
            onClick={() => changePage(page - 1)}
          >
            Previous
          </Button>
          <span>Page {page + 1}</span>
          <Button
            className="ns-secondary"
            disabled={busy || !results.more}
            onClick={() => changePage(page + 1)}
          >
            Next
          </Button>
        </nav>
      )}
    </section>
  );
}
