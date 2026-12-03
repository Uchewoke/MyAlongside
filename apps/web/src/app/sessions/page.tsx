import { Suspense } from "react";
import { SessionsPage } from "@/components/monetization/SessionsPage";

export const metadata = { title: "Live sessions | MyAlongside" };

export default function Page() {
  return (
    <Suspense fallback={<div className="py-20 text-center text-stone-400">Loading…</div>}>
      <SessionsPage />
    </Suspense>
  );
}
