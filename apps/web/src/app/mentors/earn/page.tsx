import { Suspense } from "react";
import { EarnPage } from "@/components/monetization/MentorPages";

export const metadata = { title: "Become a mentor | MyAlongside" };

export default function Page() {
  return (
    <Suspense fallback={<div className="py-20 text-center text-stone-400">Loading…</div>}>
      <EarnPage />
    </Suspense>
  );
}
