import { Suspense } from "react";
import { BillingPage } from "@/components/monetization/MenteePages";

export const metadata = { title: "Billing | MyAlongside" };

export default function Page() {
  return (
    <Suspense fallback={<div className="py-20 text-center text-stone-400">Loading…</div>}>
      <BillingPage />
    </Suspense>
  );
}
