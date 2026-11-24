import { Suspense } from "react";
import { PlanSuccessPage } from "@/components/monetization/MenteePages";

export const metadata = { title: "Welcome | MyAlongside" };

export default function Page() {
  return (
    <Suspense fallback={<div className="py-20 text-center text-stone-400">Loading…</div>}>
      <PlanSuccessPage />
    </Suspense>
  );
}
