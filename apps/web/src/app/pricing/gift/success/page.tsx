import { Suspense } from "react";
import { GiftSuccessPage } from "@/components/monetization/MenteePages";

export const metadata = { title: "Thank you | MyAlongside" };

export default function Page() {
  return (
    <Suspense fallback={<div className="py-20 text-center text-stone-400">Loading…</div>}>
      <GiftSuccessPage />
    </Suspense>
  );
}
