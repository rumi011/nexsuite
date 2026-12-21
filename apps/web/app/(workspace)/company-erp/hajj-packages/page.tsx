import { notFound } from "next/navigation";
import { requireSession } from "../../dashboard/session";
import { HajjPackagesView } from "../../operations/hajj-packages-view";

export default async function HajjPackagesPage() {
  const context = await requireSession();
  if (!context.hajjPackages) notFound();
  return <HajjPackagesView />;
}
