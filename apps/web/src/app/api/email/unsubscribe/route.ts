// /api/email/unsubscribe?l=<lead id>&t=<token>
// GET  shows a confirmation page with a button. It changes nothing, because
//      mail scanners open links in emails automatically.
// POST unsubscribes: from that button, or from the mail app's one-click
//      unsubscribe (RFC 8058: body "List-Unsubscribe=One-Click").
import { unsubscribeLead, verifyUnsubscribe } from '@/lib/email/unsubscribe';

export const dynamic = 'force-dynamic';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function page(title: string, bodyHtml: string, status = 200): Response {
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)} | MyAlongside</title>
<style>
body{margin:0;background:#f2f5f7;color:#1c2738;font:16px/1.6 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}
main{max-width:34rem;margin:12vh auto 0;padding:0 1.25rem}
.card{background:#fff;border-radius:12px;padding:2rem 1.5rem}
h1{font-size:1.5rem;margin:0 0 .75rem}p{margin:0 0 1rem}
button{font:inherit;font-weight:700;background:#f4c66b;color:#1c2738;border:0;border-radius:8px;padding:.75rem 1.4rem;cursor:pointer}
button:focus-visible{outline:3px solid #1c2738;outline-offset:2px}
.fine{font-size:.875rem;color:#4a5a70;margin-top:1.5rem}a{color:inherit}
</style></head>
<body><main><div class="card"><h1>${esc(title)}</h1>${bodyHtml}</div>
<p class="fine">MyAlongside is peer support, not therapy or a substitute for professional care. If you're in crisis, call or text <a href="tel:988"><strong>988</strong></a> (Suicide &amp; Crisis Lifeline) or call 911.</p>
</main></body></html>`;
  return new Response(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

const invalid = () =>
  page(
    "This link doesn't work",
    '<p>The unsubscribe link looks incomplete. Use the link at the bottom of any of our emails, or reply to the email and we will take you off the list.</p>',
    400,
  );

export async function GET(req: Request) {
  const url = new URL(req.url);
  const l = url.searchParams.get('l');
  const t = url.searchParams.get('t');
  if (!verifyUnsubscribe(l, t)) return invalid();

  const action = `/api/email/unsubscribe?${new URLSearchParams({ l, t: t! }).toString()}`;
  return page(
    'Unsubscribe from MyAlongside emails?',
    `<p>You won't get any more follow-up emails about the guide.</p>
<form method="post" action="${esc(action)}"><button type="submit">Unsubscribe</button></form>`,
  );
}

export async function POST(req: Request) {
  const url = new URL(req.url);
  const l = url.searchParams.get('l');
  const t = url.searchParams.get('t');
  const body = await req.text().catch(() => '');
  const oneClick = body.includes('List-Unsubscribe=One-Click');

  if (!verifyUnsubscribe(l, t)) {
    return oneClick ? new Response('invalid', { status: 400 }) : invalid();
  }

  try {
    await unsubscribeLead(l); // 'not_found' is fine too: nothing left to send to
  } catch (err) {
    console.error('[email/unsubscribe] failed', err);
    return oneClick
      ? new Response('error', { status: 500 })
      : page('Something went wrong', '<p>We could not save that just now. Please try the link again in a minute.</p>', 500);
  }

  if (oneClick) return new Response('ok', { status: 200 });
  return page("You're unsubscribed", "<p>You won't get any more of these emails. Take care of yourself.</p>");
}
