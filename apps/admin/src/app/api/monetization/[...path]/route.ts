import { NextRequest, NextResponse } from "next/server";
import { getAdminSession } from "@/lib/admin-auth";
import { assertSameOrigin } from "@/lib/csrf";

const backendUrl = process.env.BACKEND_URL || process.env.NEXT_PUBLIC_BACKEND_URL || "http://localhost:4000";

/**
 * Server-side proxy for /api/admin/monetization/* only. The browser never
 * sees the backend JWT. Mutations require same-origin (CSRF) and the
 * optional step-up MFA code header is forwarded for money-moving actions.
 * The backend enforces Permission.admin() (+ step-up) on every route.
 */
async function proxy(req: NextRequest, params: Promise<{ path: string[] }>) {
  if (req.method !== "GET") {
    const csrf = assertSameOrigin(req);
    if (csrf) return csrf;
  }
  const session = await getAdminSession();
  if (!session) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });

  const { path } = await params;
  if (!path.length || path.some((seg) => !/^[A-Za-z0-9_:.-]{1,120}$/.test(seg) || seg === ".." || seg === ".")) {
    return NextResponse.json({ error: "Invalid path." }, { status: 400 });
  }
  const url = `${backendUrl}/api/admin/monetization/${path.map(encodeURIComponent).join("/")}${req.nextUrl.search}`;

  const headers: Record<string, string> = { Authorization: `Bearer ${session.token}` };
  const stepUp = req.headers.get("x-stepup-code");
  if (stepUp && /^[A-Za-z0-9-]{4,32}$/.test(stepUp)) headers["x-stepup-code"] = stepUp;
  let body: string | undefined;
  if (req.method !== "GET") {
    headers["Content-Type"] = "application/json";
    body = await req.text();
    if (body.length > 64_000) return NextResponse.json({ error: "Request too large." }, { status: 413 });
  }

  const res = await fetch(url, { method: req.method, headers, body, cache: "no-store" });
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.startsWith("text/csv")) {
    return new NextResponse(await res.text(), {
      status: res.status,
      headers: { "Content-Type": contentType, "Content-Disposition": res.headers.get("content-disposition") ?? "attachment" },
    });
  }
  const payload = await res.json().catch(() => ({ error: "Request failed." }));
  return NextResponse.json(payload, { status: res.status });
}

type Ctx = { params: Promise<{ path: string[] }> };
export const GET = (req: NextRequest, ctx: Ctx) => proxy(req, ctx.params);
export const POST = (req: NextRequest, ctx: Ctx) => proxy(req, ctx.params);
export const PUT = (req: NextRequest, ctx: Ctx) => proxy(req, ctx.params);
