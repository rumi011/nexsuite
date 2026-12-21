import { notFound, redirect } from "next/navigation";
import { PageHeading } from "../../../components/admin-ui";
import { visibleCompanyMenu } from "../../../components/company-menu";
import { requireSession } from "../../dashboard/session";
import { CrmView } from "../../operations/crm-view";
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
  if (item.crm && context.crmAreas?.includes(item.crm))
    return (
      <CrmView
        key={item.slug}
        area={item.crm}
        canOpenTravellers={context.crmAreas.includes("travellers")}
        legacyCustomers={context.operationAreas?.includes("customers") ?? false}
      />
    );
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
