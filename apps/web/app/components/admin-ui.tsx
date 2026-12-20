"use client";
import Link from "next/link";
import { useRef, type ButtonHTMLAttributes, type ReactNode } from "react";

export function Brand() {
  return (
    <span className="ns-brand">
      <span aria-hidden className="ns-mark">
        N
      </span>
      NexSuite
    </span>
  );
}
export function Button({
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button className={"ns-button " + className} {...props} />;
}
export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <label className="ns-field">
      {label}
      {children}
    </label>
  );
}
export function PageHeading({
  parent,
  title,
  description,
  action,
}: {
  parent: string;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="ns-heading">
      <div>
        <nav aria-label="Breadcrumb" className="ns-crumb">
          <Link href="/dashboard">{parent}</Link>
          <span aria-hidden> / </span>
          <span aria-current="page">{title}</span>
        </nav>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {action}
    </div>
  );
}
export function Feedback({
  error,
  children,
}: {
  error?: boolean;
  children: ReactNode;
}) {
  return (
    <p
      className={error ? "ns-error" : "ns-feedback"}
      role={error ? "alert" : "status"}
    >
      {children}
    </p>
  );
}
export function StatusBadge({ state }: { state: string }) {
  const normalized = state.toUpperCase();
  const tone = [
    "ACTIVE",
    "TRIAL",
    "ACCEPTED",
    "VERIFIED",
    "PAID",
    "APPROVED",
  ].includes(normalized)
    ? "success"
    : ["SUSPENDED", "EXPIRED", "CLOSED", "CANCELLED", "REJECTED"].includes(
          normalized,
        )
      ? "danger"
      : "neutral";
  return (
    <span className="ns-state-badge" data-tone={tone}>
      {state}
    </span>
  );
}
export function AuthFrame({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <main className="ns-auth">
      <aside className="ns-auth-brand">
        <Brand />
        <div>
          <p className="ns-overline">NexSuite ERP</p>
          <h2>Manage your agency in one workspace.</h2>
          <p>Access your company or platform account.</p>
        </div>
      </aside>
      <div className="ns-auth-content">
        <div className="ns-auth-form">
          <h1>{title}</h1>
          <p className="ns-description">{description}</p>
          {children}
        </div>
      </div>
    </main>
  );
}
export function ConfirmDialog({
  title,
  children,
  onConfirm,
}: {
  title: string;
  children: ReactNode;
  onConfirm: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  return (
    <>
      <Button
        type="button"
        className="ns-secondary"
        onClick={() => ref.current?.showModal()}
      >
        {title}
      </Button>
      <dialog ref={ref} className="ns-dialog" aria-label={title}>
        <h2>{title}</h2>
        <p>{children}</p>
        <form method="dialog">
          <Button className="ns-secondary" autoFocus>
            Cancel
          </Button>
          <Button onClick={onConfirm}>{title}</Button>
        </form>
      </dialog>
    </>
  );
}
export function DetailTable({
  rows,
}: {
  rows: readonly (readonly [string, string])[];
}) {
  return (
    <div className="ns-table-wrap">
      <table className="ns-table">
        <thead>
          <tr>
            <th scope="col">Field</th>
            <th scope="col">Value</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([field, value]) => (
            <tr key={field}>
              <th scope="row">{field}</th>
              <td>{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function WorkspaceLink({
  item,
  current,
  onClick,
}: {
  item: { href: string; label: string; icon: string };
  current?: boolean;
  onClick?: () => void;
}) {
  return (
    <Link
      href={item.href}
      aria-label={item.label}
      aria-current={current ? "page" : undefined}
      title={item.label}
      onClick={() => onClick?.()}
    >
      <span aria-hidden className="ns-icon">
        {item.icon}
      </span>
      <span className="ns-nav-label">{item.label}</span>
    </Link>
  );
}
