// The "guide_followup" sequence: four short emails after someone downloads
// The First 30 Days. Day 0, 1, 3 and 7. Plain text plus simple HTML, no images.
//
// Copy rules (MYALONGSIDE_GROWTH_SYSTEMS.md A1 + A5): only confirmed product facts,
// no testimonials or statistics, warm and plain, no urgency tricks. Every email
// ends with the unsubscribe link, the 988 line and the postal address.
import { SITE_URL } from '../config';

export const FOLLOWUP_STEPS = [0, 1, 3, 7] as const;
export type FollowupStep = (typeof FOLLOWUP_STEPS)[number];

export type RenderedEmail = { subject: string; html: string; text: string };

type Vars = { firstName: string | null; unsubscribeUrl: string };

const GUIDE_PDF = `${SITE_URL}/downloads/the-first-30-days-myalongside.pdf`;
const CRISIS_LINE =
  "MyAlongside is peer support, not therapy or a substitute for professional care. If you're in crisis, call or text 988 (Suicide & Crisis Lifeline) or call 911.";

function signupUrl(step: FollowupStep): string {
  const q = new URLSearchParams({
    life_event: 'divorce_separation',
    utm_source: 'email',
    utm_medium: 'nurture',
    utm_campaign: 'guide_followup',
    utm_content: `day${step}`,
  });
  return `${SITE_URL}/signup?${q.toString()}`;
}

// ---- tiny building blocks ------------------------------------------------

type Block =
  | { p: string } // paragraph; **bold** allowed
  | { list: string[]; ordered?: boolean }
  | { button: string; href: string }
  | { link: string; href: string; before?: string; after?: string };

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const bold = (s: string) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
const plain = (s: string) => s.replace(/\*\*(.+?)\*\*/g, '$1');

const P = 'margin:0 0 16px;font-size:16px;line-height:1.6;color:#1c2738;';

function blockHtml(b: Block): string {
  if ('p' in b) return `<p style="${P}">${bold(b.p)}</p>`;
  if ('list' in b) {
    const tag = b.ordered ? 'ol' : 'ul';
    const items = b.list.map((i) => `<li style="margin:0 0 8px;">${bold(i)}</li>`).join('');
    return `<${tag} style="${P}padding-left:22px;">${items}</${tag}>`;
  }
  if ('button' in b) {
    return `<p style="margin:8px 0 24px;"><a href="${esc(b.href)}" style="display:inline-block;background:#f4c66b;color:#1c2738;font-weight:700;font-size:16px;text-decoration:none;padding:12px 22px;border-radius:8px;">${esc(b.button)}</a></p>`;
  }
  return `<p style="${P}">${bold(b.before ?? '')}<a href="${esc(b.href)}" style="color:#1c2738;">${esc(b.link)}</a>${bold(b.after ?? '')}</p>`;
}

function blockText(b: Block): string {
  if ('p' in b) return plain(b.p);
  if ('list' in b) return b.list.map((i, n) => `${b.ordered ? `${n + 1}.` : '-'} ${plain(i)}`).join('\n');
  if ('button' in b) return `${b.button}: ${b.href}`;
  return `${plain(b.before ?? '')}${b.link} (${b.href})${plain(b.after ?? '')}`;
}

function render(subject: string, v: Vars, blocks: Block[]): RenderedEmail {
  const hello = v.firstName ? `Hi ${v.firstName.trim()},` : 'Hi there,';
  const signoff = ['Take care,', 'The MyAlongside team'];
  const address = process.env.COMPANY_POSTAL_ADDRESS ?? '';
  const why = "You're getting this because you downloaded The First 30 Days from MyAlongside.";

  const text = [
    hello,
    ...blocks.map(blockText),
    signoff.join('\n'),
    '--',
    `${why}\nUnsubscribe: ${v.unsubscribeUrl}`,
    CRISIS_LINE,
    `MyAlongside, ${address}`,
  ].join('\n\n');

  const small = 'margin:0 0 10px;font-size:13px;line-height:1.5;color:#4a5a70;';
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#f2f5f7;">
<div style="max-width:560px;margin:0 auto;padding:32px 20px;font-family:system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<div style="background:#ffffff;border-radius:12px;padding:28px 24px;">
<p style="${P}">${esc(hello)}</p>
${blocks.map(blockHtml).join('\n')}
<p style="${P}margin-bottom:0;">${signoff.map(esc).join('<br>')}</p>
</div>
<div style="padding:20px 4px 0;">
<p style="${small}">${esc(why)} <a href="${esc(v.unsubscribeUrl)}" style="color:#4a5a70;">Unsubscribe</a></p>
<p style="${small}">${esc(CRISIS_LINE)}</p>
<p style="${small}">MyAlongside, ${esc(address)}</p>
</div>
</div>
</body></html>`;

  return { subject, html, text };
}

// ---- the four emails -----------------------------------------------------

export function guideFollowup(step: FollowupStep, v: Vars): RenderedEmail {
  switch (step) {
    case 0:
      return render('Your guide: The First 30 Days', v, [
        { p: 'Thank you for downloading The First 30 Days. Here is your copy:' },
        { button: 'Download the guide (PDF)', href: GUIDE_PDF },
        {
          p: "Start with Week 1. The rest can wait. You don't need to read it all at once, and you don't need to have anything figured out today.",
        },
        {
          p: 'A word about us: MyAlongside matches people going through a separation with a mentor who has been through one too. If you ever want someone to talk to, we are here.',
        },
      ]);

    case 1:
      return render('The decisions that can wait', v, [
        { p: 'In the first week after a separation, everything can feel urgent. Most of it is not.' },
        { p: 'Week 1 of the guide asks you to look after three things:' },
        {
          list: [
            '**Sleep**, even if it is patchy. Rest when you can.',
            '**Food.** Simple meals count.',
            '**Big decisions.** Where you can, give yourself time before choices like moving out of your home or making large money moves, and get proper advice first.',
          ],
        },
        { p: 'It is okay to go slowly. Getting through the day is enough for now.' },
        {
          before: 'When you feel ready, it can help to talk with someone who has been through it. ',
          link: 'That is what MyAlongside is for',
          href: signupUrl(1),
          after: '.',
        },
      ]);

    case 3:
      return render('Who to call for what', v, [
        { p: 'Week 3 of the guide is about building your support. Different people help with different things:' },
        {
          list: [
            '**A friend or family member:** company, a meal, someone to sit with.',
            '**An attorney or mediator:** legal questions, parenting plans, dividing property.',
            '**A licensed counselor:** grief, anxiety, or feelings that are hard to carry.',
            '**A peer mentor:** someone who has lived through a separation and can share what helped them.',
          ],
        },
        {
          p: 'A peer mentor **is** someone who has been where you are, listens, and shares their own experience. A peer mentor **is not** a therapist, a lawyer, or a substitute for professional care.',
        },
        {
          p: 'MyAlongside matches you with a peer mentor, usually within minutes. Your first 30 days are free, and no card is needed.',
        },
        { button: 'Start your free 30 days', href: signupUrl(3) },
      ]);

    case 7:
      return render("Talk with someone who's been there", v, [
        { p: 'Here is how MyAlongside works:' },
        {
          ordered: true,
          list: [
            '**Pick what you are facing:** divorce, separation, or another life event.',
            '**Get matched** with a mentor who has lived it, usually within minutes.',
            '**Chat at your own pace.**',
          ],
        },
        {
          p: 'You can stay anonymous and switch mentors anytime. Every mentor is screened with an ID check, an interview and training.',
        },
        { p: 'It is free for 30 days with no card needed, then $5.99 a month if you stay. Cancel anytime.' },
        { button: 'Talk with a mentor', href: signupUrl(7) },
        {
          p: 'This is our last email in this series. The guide is yours to keep, and we are here whenever you are ready.',
        },
      ]);
  }
}
