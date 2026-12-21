import { notFound, redirect } from "next/navigation";
import { PageHeading } from "../../../components/admin-ui";
import { visibleCompanyMenu } from "../../../components/company-menu";
import { requireSession } from "../../dashboard/session";
import { OperationsView } from "../../operations/view";

export default async function CompanyErpPage({
  params,
}: {
  params: Promise<{ page: string }>;
}) {
  const { page } = await params;
  const context = await requireSession();
  const menu = visibleCompanyMenu(context);
  const group = menu.find(({ pages }) =>
    pages.some(({ slug }) => slug === page),
  );
  const item = group?.pages.find(({ slug }) => slug === page);
  if (!group || !item) notFound();
  if (item.team) redirect("/team");
  if (item.operation)
    return (
      <OperationsView
        key={item.slug}
        initialArea={item.operation}
        title={item.label}
        parent={group.label}
      />
    );
  return (
    <div className="ns-feature-page">
      <PageHeading
        parent={group.label}
        title={item.label}
        description="Coming soon"
      />
    </div>
  );
}
