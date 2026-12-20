import { redirect } from "next/navigation";
import { requireSession } from "../dashboard/session";
import { OperationsView } from "./view";

export default async function OperationsPage() {
  const context = await requireSession();
  if (context.realm !== "company" || context.role !== "ADMIN")
    redirect("/dashboard");
  return <OperationsView />;
}
