// Sends one email through Resend. Every email carries the one-click unsubscribe
// headers (RFC 8058) that Gmail and Yahoo require for bulk senders.
import { Resend } from 'resend';
import { emailConfigError, mayEmail } from './config';

export type OutgoingEmail = {
  to: string;
  subject: string;
  html: string;
  text: string;
  unsubscribeUrl: string;
  /** Same key → Resend sends at most once, even if this call is retried. */
  idempotencyKey: string;
};

export type SendResult = { ok: true; id: string } | { ok: false; error: string };

let client: Resend | null = null;

export async function sendEmail(email: OutgoingEmail): Promise<SendResult> {
  const configError = emailConfigError();
  if (configError) return { ok: false, error: configError };
  // Second line of defence: previews and local runs never email real leads.
  if (!mayEmail(email.to)) return { ok: false, error: 'Blocked: not in EMAIL_TEST_ALLOWLIST outside production.' };

  client ??= new Resend(process.env.RESEND_API_KEY);
  try {
    const { data, error } = await client.emails.send(
      {
        from: process.env.EMAIL_FROM!,
        to: email.to,
        replyTo: process.env.EMAIL_REPLY_TO || undefined,
        subject: email.subject,
        html: email.html,
        text: email.text,
        headers: {
          'List-Unsubscribe': `<${email.unsubscribeUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
      },
      { idempotencyKey: email.idempotencyKey },
    );
    if (error || !data) return { ok: false, error: error?.message ?? 'Resend returned no message id.' };
    return { ok: true, id: data.id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
