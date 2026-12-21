"use client";
import type { ReactNode } from "react";

const glyphs = {
  view: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  edit: "m14 5 5 5M4 20l5-1L21 7l-5-5L4 14l0 6Z",
  delete: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5",
  filter: "M3 5h18l-7 8v5l-4 2v-7L3 5Z",
  search: "M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0Zm-1 5 5 5",
  add: "M12 4v16M4 12h16",
};
export function ListIcon({ name }: { name: keyof typeof glyphs }) {
  return (
    <svg
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={glyphs[name]} />
    </svg>
  );
}
export function ListAction({
  name,
  label,
  unavailable,
  onClick,
  expanded,
  controls,
}: {
  name: keyof typeof glyphs;
  label: string;
  unavailable?: string | undefined;
  onClick: () => void;
  expanded?: boolean;
  controls?: string;
}) {
  return (
    <button
      type="button"
      className="ns-list-action"
      data-action={name}
      aria-label={unavailable ? label + ": " + unavailable : label}
      title={unavailable ?? label}
      aria-disabled={unavailable ? true : undefined}
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={() => {
        if (!unavailable) onClick();
      }}
    >
      <ListIcon name={name} />
    </button>
  );
}
export function ListSearch({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
}) {
  return (
    <label className="ns-list-search">
      <ListIcon name="search" />
      <input
        type="search"
        aria-label={label}
        placeholder="Search records"
        maxLength={80}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}
export function ListPagination({
  page,
  hasNext,
  count,
  onChange,
}: {
  page: number;
  hasNext: boolean;
  count: number;
  onChange: (page: number) => void;
}) {
  return (
    <nav className="ns-list-pagination" aria-label="Pagination">
      <span className="ns-list-range">
        {count
          ? "Showing " + (page * 10 + 1) + "–" + (page * 10 + count)
          : "No records"}
      </span>
      <button type="button" disabled={!page} onClick={() => onChange(page - 1)}>
        Previous
      </button>
      <span>Page {page + 1}</span>
      <button
        type="button"
        disabled={!hasNext}
        onClick={() => onChange(page + 1)}
      >
        Next
      </button>
    </nav>
  );
}
export function ShortReference({ children }: { children: string }) {
  return (
    <abbr title={children} className="ns-short-reference">
      {children.slice(0, 8)}
    </abbr>
  );
}
export function ListFilters({
  children,
  id,
}: {
  children: ReactNode;
  id: string;
}) {
  return (
    <div className="ns-list-filters" id={id}>
      {children}
    </div>
  );
}
