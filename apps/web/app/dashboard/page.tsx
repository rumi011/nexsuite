import { requireSession } from "./session";
import { DashboardClient } from "./view";
export default async function Dashboard() {
  return <DashboardClient context={await requireSession()} />;
}
