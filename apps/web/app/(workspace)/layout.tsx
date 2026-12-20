import { WorkspaceShell } from "../components/workspace";
import { requireSession } from "./dashboard/session";
import type { ReactNode } from "react";

export default async function AuthenticatedLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <WorkspaceShell context={await requireSession()}>{children}</WorkspaceShell>
  );
}
