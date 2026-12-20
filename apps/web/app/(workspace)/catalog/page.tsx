import { redirect } from "next/navigation";
import { requireSession } from "../dashboard/session";
import { CatalogView } from "./view";

export default async function CatalogPage() {
  const session = await requireSession();
  if (session.realm !== "platform" || session.role !== "SUPER_ADMIN")
    redirect("/dashboard");
  return <CatalogView />;
}
