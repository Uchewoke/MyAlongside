import { Suspense } from "react";
import { TrainingModulePage } from "@/components/monetization/MentorPages";

export const metadata = { title: "Training | MyAlongside" };

export default function Page() {
  return (
    <Suspense fallback={<div className="py-20 text-center text-stone-400">Loading…</div>}>
      <TrainingModulePage />
    </Suspense>
  );
}
