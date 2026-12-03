import { redirect } from "next/navigation";
import { getAdminSession } from "@/lib/admin-auth";
import { PageHeader } from "@/components/monetization/ui";
import { SponsorsGifts } from "@/components/monetization/SponsorsGifts";

export const metadata = { title: "Sponsors, gifts & scholarships | MyAlongside Admin" };

export default async function Page() {
  const session = await getAdminSession();
  if (!session) redirect("/login");
  return (
    <main className="p-2 md:p-4">
      <PageHeader eyebrow="Monetization" title="Sponsors, gifts & scholarships">
        B2B2C sponsor codes, gift codes and the Pay It Forward scholarship pool.
      </PageHeader>
      <div className="mt-8 max-w-6xl">
        <SponsorsGifts />
      </div>
    </main>
  );
}
