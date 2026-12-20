import { redirect } from "next/navigation";
import { requireSession } from "../dashboard/session";
import { InitialAdminView } from "./view";

export default async function InitialAdminPage() {
  const session = await requireSession();
  if (session.realm !== "platform" || session.role !== "SUPER_ADMIN")
    redirect("/dashboard");
  return <InitialAdminView />;
}
