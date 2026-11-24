import { Suspense } from "react";
import { RedeemPage } from "@/components/monetization/MenteePages";

export const metadata = { title: "Redeem a code | MyAlongside" };

export default function Page() {
  return (
    <Suspense fallback={<div className="py-20 text-center text-stone-400">Loading…</div>}>
      <RedeemPage />
    </Suspense>
  );
}
