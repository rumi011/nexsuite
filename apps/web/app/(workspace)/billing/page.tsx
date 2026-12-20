import { redirect } from "next/navigation";
import { requireSession } from "../dashboard/session";
import { BillingView } from "./view";

export default async function BillingPage() {
  const session = await requireSession();
  if (session.realm !== "platform" || session.role !== "SUPER_ADMIN")
    redirect("/dashboard");
  return <BillingView />;
}
