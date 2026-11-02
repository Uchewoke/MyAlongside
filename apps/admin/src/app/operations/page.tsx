import { redirect } from "next/navigation";
import { getAdminSession } from "@/lib/admin-auth";
import { OpsManager } from "@/components/OpsManager";

export const metadata = {
  title: "AI Operations Manager | MyAlongside Admin",
};

export default async function OperationsPage() {
  const session = await getAdminSession();
  if (!session) redirect("/login");

  return <OpsManager />;
}
