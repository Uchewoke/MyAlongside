import { Suspense } from "react";
import PricingPage from "@/components/monetization/PricingPage";

export const metadata = { title: "Plans & pricing | MyAlongside" };

export default function Page() {
  return (
    <Suspense fallback={<div className="py-20 text-center text-stone-400">Loading…</div>}>
      <PricingPage />
    </Suspense>
  );
}
