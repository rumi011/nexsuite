import { redirect } from "next/navigation";
import { requireSession } from "../dashboard/session";
import { RegistryView } from "./view";
export default async function Companies() {
  const session = await requireSession();
  if (session.realm !== "platform" || session.role !== "SUPER_ADMIN")
    redirect("/dashboard");
  return <RegistryView />;
}
