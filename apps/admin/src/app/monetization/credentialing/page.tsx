import { redirect } from "next/navigation";
import { getAdminSession } from "@/lib/admin-auth";
import { PageHeader } from "@/components/monetization/ui";
import { CredentialingAdmin } from "@/components/monetization/CredentialingAdmin";

export const metadata = { title: "Credentialing | MyAlongside Admin" };

export default async function Page() {
  const session = await getAdminSession();
  if (!session) redirect("/login");
  return (
    <main className="p-2 md:p-4">
      <PageHeader eyebrow="Mentor ladder" title="Credentialing">
        Review queue, FCRA background-check decisions, external credential verification and expirations.
      </PageHeader>
      <div className="mt-8 max-w-6xl">
        <CredentialingAdmin />
      </div>
    </main>
  );
}
