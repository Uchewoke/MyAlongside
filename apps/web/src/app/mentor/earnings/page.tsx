import { Suspense } from "react";
import { EarningsPage } from "@/components/monetization/MentorPages";

export const metadata = { title: "Earnings | MyAlongside" };

export default function Page() {
  return (
    <Suspense fallback={<div className="py-20 text-center text-stone-400">Loading…</div>}>
      <EarningsPage />
    </Suspense>
  );
}
