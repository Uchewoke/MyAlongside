import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/admin-auth";

const backendUrl = process.env.BACKEND_URL || process.env.NEXT_PUBLIC_BACKEND_URL || "http://localhost:4000";

/** GET /api/ops/snapshot — counts-only platform health for the Operations Manager. */
export async function GET() {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const res = await fetch(`${backendUrl}/api/ops/snapshot`, {
    headers: { Authorization: `Bearer ${session.token}` },
    cache: "no-store",
  });
  const payload = await res.json().catch(() => ({ error: "Snapshot request failed." }));
  return NextResponse.json(payload, { status: res.status });
}
