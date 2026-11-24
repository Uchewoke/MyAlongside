import { redirect } from "next/navigation";
import { getAdminSession } from "@/lib/admin-auth";
import { PageHeader } from "@/components/monetization/ui";
import { MonetizationOverview } from "@/components/monetization/Overview";

export const metadata = { title: "Pricing, payouts & credentialing | MyAlongside Admin" };

export default async function Page() {
  const session = await getAdminSession();
  if (!session) redirect("/login");
  return (
    <main className="p-2 md:p-4">
      <PageHeader eyebrow="Monetization" title="Pricing, payouts & credentialing">
        Feature flags and the numbers that matter: MRR, conversion, scholarship months, mentor levels and payout share.
      </PageHeader>
      <div className="mt-8 max-w-6xl">
        <MonetizationOverview />
      </div>
    </main>
  );
}
