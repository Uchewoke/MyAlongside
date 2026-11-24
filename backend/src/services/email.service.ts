// Transactional email to users (password reset, …) via Resend.
//
// Env:
//   RESEND_API_KEY - from resend.com
//   EMAIL_FROM     - sender on a Resend-verified domain, e.g. "MyAlongside <no-reply@myalongside.com>"
//                    (falls back to NOTIFY_FROM). Can't be a gmail.com address.
//   EMAIL_REPLY_TO - where user replies go, e.g. myalongside@gmail.com (optional)

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

async function sendEmail(to: string, subject: string, html: string, text: string): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM ?? process.env.NOTIFY_FROM;
  const replyTo = process.env.EMAIL_REPLY_TO;
  if (!apiKey || !from) {
    console.error("[email] RESEND_API_KEY / EMAIL_FROM not configured — email not sent:", subject);
    return false;
  }

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ from, to: [to], subject, html, text, ...(replyTo ? { reply_to: replyTo } : {}) }),
    });
    if (!res.ok) {
      console.error(`[email] Resend rejected "${subject}": ${res.status} ${await res.text().catch(() => "")}`);
    }
    return res.ok;
  } catch (err) {
    console.error(`[email] Failed to send "${subject}":`, err);
    return false;
  }
}

export async function sendPasswordResetEmail(
  to: string,
  name: string,
  resetUrl: string,
  expiresInMinutes: number
): Promise<boolean> {
  const html = `
  <div style="font-family:system-ui,sans-serif;max-width:520px;margin:0 auto;color:#1a1a1a">
    <h2 style="margin:0 0 12px;font-size:20px">Reset your password</h2>
    <p style="font-size:14px;line-height:1.6">Hi ${escapeHtml(name)},</p>
    <p style="font-size:14px;line-height:1.6">We received a request to reset the password for your MyAlongside account. Click the button below to choose a new one.</p>
    <p style="margin:24px 0"><a href="${escapeHtml(resetUrl)}" style="background:#0E7C7B;color:#fff;text-decoration:none;padding:11px 18px;border-radius:9px;font-weight:600;font-size:14px">Reset password</a></p>
    <p style="font-size:13px;color:#667;line-height:1.6">This link expires in ${expiresInMinutes} minutes and can only be used once. If you didn't ask to reset your password, you can ignore this email — your password won't change.</p>
    <p style="font-size:12px;color:#99a;word-break:break-all">If the button doesn't work, paste this link into your browser:<br>${escapeHtml(resetUrl)}</p>
  </div>`;

  const text =
    `Hi ${name},\n\n` +
    `We received a request to reset the password for your MyAlongside account.\n` +
    `Choose a new password here (expires in ${expiresInMinutes} minutes, single use):\n\n${resetUrl}\n\n` +
    `If you didn't ask to reset your password, you can ignore this email.`;

  return sendEmail(to, "Reset your MyAlongside password", html, text);
}

/**
 * Plain notification email (gift codes, reminders, credential expiry, Journey
 * Pass prompts). Paragraphs are escaped; the optional CTA renders as a button.
 */
export async function sendNotificationEmail(
  to: string,
  subject: string,
  paragraphs: string[],
  cta?: { label: string; url: string }
): Promise<boolean> {
  const body = paragraphs
    .map((p) => `<p style="font-size:14px;line-height:1.6">${escapeHtml(p)}</p>`)
    .join("\n");
  const button = cta
    ? `<p style="margin:24px 0"><a href="${escapeHtml(cta.url)}" style="background:#0E7C7B;color:#fff;text-decoration:none;padding:11px 18px;border-radius:9px;font-weight:600;font-size:14px">${escapeHtml(cta.label)}</a></p>`
    : "";
  const html = `<div style="font-family:system-ui,sans-serif;max-width:520px;margin:0 auto;color:#1a1a1a">
    <h2 style="margin:0 0 12px;font-size:20px">${escapeHtml(subject)}</h2>${body}${button}</div>`;
  const text = [...paragraphs, cta ? `${cta.label}: ${cta.url}` : ""].filter(Boolean).join("\n\n");
  return sendEmail(to, subject, html, text);
}
