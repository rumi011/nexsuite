import { notFound } from "next/navigation";
import { requireSession } from "../../../dashboard/session";
import { HajjPackageScreen } from "../../../operations/hajj-package-screen";

export default async function HajjPackagePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const context = await requireSession();
  if (!context.hajjPackages || (id !== "new" && !/^[a-f0-9-]{36}$/i.test(id)))
    notFound();
  return <HajjPackageScreen key={id} id={id} />;
}
