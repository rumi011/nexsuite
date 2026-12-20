import { redirect } from "next/navigation";
import { requireSession } from "../dashboard/session";
import { TeamView } from "./view";

export default async function TeamPage() {
  const session = await requireSession();
  const platform =
    session.realm === "platform" && session.role === "SUPER_ADMIN";
  if (!platform && (session.realm !== "company" || session.role !== "ADMIN"))
    redirect("/dashboard");
  return <TeamView platform={platform} />;
}
