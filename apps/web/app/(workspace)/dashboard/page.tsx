import { requireSession } from "./session";
import { DashboardOverview } from "./view";

export default async function Dashboard() {
  return <DashboardOverview context={await requireSession()} />;
}
