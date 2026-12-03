import { redirect } from "next/navigation";
import { getAdminSession } from "@/lib/admin-auth";
import { PageHeader } from "@/components/monetization/ui";
import { PricingEditor } from "@/components/monetization/PricingEditor";

export const metadata = { title: "Plans & prices | MyAlongside Admin" };

export default async function Page() {
  const session = await getAdminSession();
  if (!session) redirect("/login");
  return (
    <main className="p-2 md:p-4">
      <PageHeader eyebrow="Monetization" title="Plans & prices">
        Edit plan copy, add Stripe Prices and tune rates, caps and thresholds. Existing Stripe Prices are never modified.
      </PageHeader>
      <div className="mt-8 max-w-6xl">
        <PricingEditor />
      </div>
    </main>
  );
}
