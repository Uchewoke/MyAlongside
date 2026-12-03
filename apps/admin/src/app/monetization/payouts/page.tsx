import { redirect } from "next/navigation";
import { getAdminSession } from "@/lib/admin-auth";
import { PageHeader } from "@/components/monetization/ui";
import { PayoutsAdmin } from "@/components/monetization/PayoutsAdmin";

export const metadata = { title: "Payouts | MyAlongside Admin" };

export default async function Page() {
  const session = await getAdminSession();
  if (!session) redirect("/login");
  return (
    <main className="p-2 md:p-4">
      <PageHeader eyebrow="Mentor pay" title="Payouts">
        Batch preview, approve, execute; adjustments and CSV export.
      </PageHeader>
      <div className="mt-8 max-w-6xl">
        <PayoutsAdmin />
      </div>
    </main>
  );
}
