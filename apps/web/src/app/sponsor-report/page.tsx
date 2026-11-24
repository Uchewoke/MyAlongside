import { Suspense } from "react";
import { SponsorReportPage } from "@/components/monetization/MenteePages";

export const metadata = { title: "Sponsor report | MyAlongside" };

export default function Page() {
  return (
    <Suspense fallback={<div className="py-20 text-center text-stone-400">Loading…</div>}>
      <SponsorReportPage />
    </Suspense>
  );
}
