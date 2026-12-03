import { redirect } from "next/navigation";
import { getAdminSession } from "@/lib/admin-auth";
import { PageHeader } from "@/components/monetization/ui";
import { SafetyAdmin } from "@/components/monetization/SafetyAdmin";

export const metadata = { title: "Safety & audits | MyAlongside Admin" };

export default async function Page() {
  const session = await getAdminSession();
  if (!session) redirect("/login");
  return (
    <main className="p-2 md:p-4">
      <PageHeader eyebrow="Mentor ladder" title="Safety & audits">
        Incident triage and flagged-only conversation audits.
      </PageHeader>
      <div className="mt-8 max-w-6xl">
        <SafetyAdmin />
      </div>
    </main>
  );
}
