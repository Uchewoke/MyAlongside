import { Suspense } from "react";
import { GiftPage } from "@/components/monetization/MenteePages";

export const metadata = { title: "Gift a Companion | MyAlongside" };

export default function Page() {
  return (
    <Suspense fallback={<div className="py-20 text-center text-stone-400">Loading…</div>}>
      <GiftPage />
    </Suspense>
  );
}
