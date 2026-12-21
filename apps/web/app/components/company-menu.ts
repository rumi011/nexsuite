export type OperationArea =
  "branches" | "customers" | "hajj" | "umrah" | "travel";

type CompanyPage = {
  slug: string;
  label: string;
  operation?: OperationArea;
  team?: true;
  hajjPackages?: true;
  crm?: "leads" | "travellers";
};

const page = (
  slug: string,
  label: string,
  operation?: OperationArea,
): CompanyPage => (operation ? { slug, label, operation } : { slug, label });

export const companyMenu = [
  {
    label: "Customers & Sales",
    pages: [
      { slug: "leads", label: "Leads", crm: "leads" } satisfies CompanyPage,
      {
        slug: "customers",
        label: "Travellers",
        crm: "travellers",
        operation: "customers",
      } satisfies CompanyPage,
      page("quotations", "Quotations & Proposals"),
    ],
  },
  {
    label: "Hajj Management",
    pages: [
      {
        slug: "hajj-packages",
        label: "Hajj Packages & Costing",
        hajjPackages: true,
      } satisfies CompanyPage,
      page("hajj-pre-registration", "Pre-registration", "hajj"),
      page("pilgrim-registration", "Pilgrim Registration"),
      page("pilgrim-replacement", "Pilgrim Replacement"),
      page("hajj-cancellation", "Hajj Cancellation"),
    ],
  },
  {
    label: "Umrah Management",
    pages: [
      page("umrah-packages", "Umrah Packages & Costing"),
      page("umrah-registration", "Registration & Bookings", "umrah"),
      page("umrah-files", "File Processing"),
      page("umrah-cancellation", "Umrah Cancellation"),
    ],
  },
  {
    label: "Tours & Travel",
    pages: [
      page("tour-packages", "Tour Packages & Itineraries"),
      page("tour-bookings", "Tour Bookings", "travel"),
      page("guides", "Guides"),
      page("tour-rescheduling", "Reschedule & Cancellation"),
    ],
  },
  {
    label: "Student Consultancy",
    pages: [
      page("student-cases", "Student Cases & Counselling"),
      page("universities", "Universities, Programs & Intakes"),
      page("student-applications", "Applications & Offers"),
      page("student-visa", "Student Visa & Pre-Departure"),
      page("student-enrollment", "Enrollment & Follow-up"),
    ],
  },
  {
    label: "Service Operations",
    pages: [
      page("documents", "Passport & Document Verification"),
      page("passport-custody", "Physical Passport Custody"),
      page("visa-applications", "Visa Applications"),
      page("flights", "Flight Reservations & Tickets"),
      page("ticket-adjustments", "Ticket Reissue, Cancellation & Refund"),
      page("hotels", "Hotels, Rooms & Allotments"),
      page("transport", "Transport & Transfers"),
      page("pilgrim-assistance", "Pilgrim QR & Emergency Assistance"),
    ],
  },
  {
    label: "Agents & Suppliers",
    pages: [
      page("agents", "Agents, Sub-Agents & Partners"),
      page("agent-agreements", "Agent Agreements"),
      page("suppliers", "Suppliers & Rate Contracts"),
    ],
  },
  {
    label: "Finance & Accounts",
    pages: [
      page("customer-invoices", "Customer Invoices & Collections"),
      page("supplier-payments", "Supplier Costs & Payments"),
      page("refunds", "Refunds & Adjustments"),
      page("accounting", "Accounting"),
    ],
  },
  {
    label: "Communications",
    pages: [
      page("campaigns", "Campaigns"),
      page("messages", "Messages & Reminders"),
      page("communication-templates", "Communication Templates"),
    ],
  },
  {
    label: "HR & Payroll",
    pages: [
      page("employees", "Employees, Departments & Designations"),
      page("salary-structure", "Salary Structure"),
      page("attendance", "Attendance"),
      page("leave", "Leave"),
      page("monthly-payroll", "Monthly Payroll & Payslips"),
      page("salary-payments", "Salary Payments"),
    ],
  },
  {
    label: "Reports",
    pages: [
      page("sales-reports", "Sales & Customer Reports"),
      page("hajj-reports", "Hajj Reports"),
      page("umrah-reports", "Umrah Reports"),
      page("tour-reports", "Tour Reports"),
      page("student-reports", "Student Consultancy Reports"),
      page("finance-reports", "Finance & Accounting Reports"),
      page("employee-report", "Employee Summary Report"),
      page("payroll-reports", "Payroll Reports"),
    ],
  },
  {
    label: "Settings & Administration",
    pages: [
      page("company-profile", "Company Profile & Branding"),
      page("branches", "Branches", "branches"),
      {
        slug: "users",
        label: "Users, Roles & Permissions",
        team: true,
      } satisfies CompanyPage,
      page("business-policies", "Business Policies & Rates"),
      page("audit-logs", "Audit Logs"),
      page("custom-domain", "Custom Domain & White Label"),
    ],
  },
];

export type CompanyNavigationContext = {
  realm: string;
  role: string | null;
  operationAreas?: string[];
  erpMenuPreview?: boolean;
  crmAreas?: string[];
  hajjPackages?: boolean;
  license?: { state: string };
};

const operationalAreas: OperationArea[] = [
  "branches",
  "customers",
  "hajj",
  "umrah",
  "travel",
];

export function companyPageHref(item: CompanyPage) {
  return item.team ? "/team" : "/company-erp/" + item.slug;
}

export function visibleCompanyMenu(context: CompanyNavigationContext) {
  if (context.realm !== "company" || context.role !== "ADMIN") return [];
  const areas = new Set(context.operationAreas);
  const team = ["ACTIVE", "TRIAL", "GRACE"].includes(
    context.license?.state ?? "",
  );
  // The complete admin operations bundle also previews the approved menu.
  // This reveals only names and informational pages, never business actions.
  const preview =
    context.erpMenuPreview && operationalAreas.every((area) => areas.has(area));
  return companyMenu
    .map(({ label, pages }) => ({
      label,
      pages: pages.filter((item) =>
        item.team
          ? team
          : Boolean(item.hajjPackages && context.hajjPackages) ||
            Boolean(item.crm && context.crmAreas?.includes(item.crm)) ||
            (item.operation ? areas.has(item.operation) : preview),
      ),
    }))
    .filter(({ pages }) => pages.length > 0);
}
