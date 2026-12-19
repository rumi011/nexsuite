import { redirect } from "next/navigation";
import { requireSession } from "../dashboard/session";
import { LicenseView } from "./view";

export default async function LicensePage() {
  const session = await requireSession();
  if (session.realm !== "platform" || session.role !== "SUPER_ADMIN")
    redirect("/dashboard");
  return <LicenseView />;
}
