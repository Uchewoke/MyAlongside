import { Suspense } from "react";
import { LadderPage } from "@/components/monetization/MentorPages";

export const metadata = { title: "Mentor ladder | MyAlongside" };

export default function Page() {
  return (
    <Suspense fallback={<div className="py-20 text-center text-stone-400">Loading…</div>}>
      <LadderPage />
    </Suspense>
  );
}
