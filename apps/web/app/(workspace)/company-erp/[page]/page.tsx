import { notFound, redirect } from "next/navigation";
import { PageHeading } from "../../../components/admin-ui";
import { visibleCompanyMenu } from "../../../components/company-menu";
import { requireSession } from "../../dashboard/session";
import { HajjPackageHolds } from "../../operations/hajj-package-holds";
import { CrmView } from "../../operations/crm-view";
import { OperationsView } from "../../operations/view";

export default async function CompanyErpPage({
  params,
  searchParams,
}: {
  params: Promise<{ page: string }>;
  searchParams: Promise<{ lead?: string | string[] }>;
}) {
  const { page } = await params;
  const { lead } = await searchParams;
  const leadId =
    typeof lead === "string" && /^[a-f0-9-]{36}$/i.test(lead)
      ? lead
      : undefined;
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
        key={item.slug + (leadId ?? "")}
        area={item.crm}
        canReadLeads={context.crmAreas.includes("leads")}
        {...(item.crm === "travellers" && leadId
          ? { initialLead: leadId }
          : {})}
      />
    );
  if (item.operation)
    return (
      <>
        <OperationsView
          key={item.slug}
          initialArea={item.operation}
          title={item.label}
          parent={group.label}
        />
        {page === "hajj-pre-registration" && context.hajjPackages && (
          <div className="ns-feature-page">
            <HajjPackageHolds />
          </div>
        )}
      </>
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
