import type { Metadata } from 'next';
import GuideForm from './GuideForm';
import { SiteHeader, SiteFooter } from './chrome';
import styles from './guide.module.css';

export const metadata: Metadata = {
  title: 'The First 30 Days: a free guide for getting through a separation | MyAlongside',
  description:
    'A free, week-by-week guide for the first 30 days after a divorce or separation. And when you want to talk, a mentor who has been through it.',
  alternates: { canonical: 'https://myalongside.com/guide' },
  openGraph: {
    title: "You don't have to face it alone",
    description: 'Free guide: the first 30 days after a divorce or separation, one week at a time.',
    url: 'https://myalongside.com/guide',
    type: 'website',
  },
};

const weeks = [
  { title: 'Steady yourself', text: 'Sleep, food, and which big decisions can safely wait.' },
  { title: 'Get organized', text: 'The documents to gather, a simple money snapshot, and a plan for the kids if you have them.' },
  { title: 'Build your support', text: 'Who to call for what: friends, a mediator or attorney, a counselor, a peer mentor.' },
  { title: 'Look ahead', text: 'Small routines that make the next month a little easier.' },
];

const steps = [
  { title: "Pick what you're facing", text: 'Divorce, separation, or another life event.' },
  { title: 'Get matched with a mentor who lived it', text: 'Usually within minutes.' },
  { title: 'Chat at your own pace', text: 'Stay anonymous if you like, and switch mentors anytime.' },
];

const facts = [
  'Every mentor is screened with an ID check, an interview and training.',
  'Messages are encrypted in transit and at rest.',
  '30 days free with no card. Then $5.99 a month.',
  'Available anywhere in the US.',
];

export default function GuidePage() {
  return (
    <>
      <SiteHeader />
      <main>
        <section className={styles.hero} aria-labelledby="hero-title">
          <div className={styles.paths} aria-hidden="true">
            <svg viewBox="0 0 1440 500" preserveAspectRatio="none">
              <path className={styles.p2} d="M-20 470 C 300 450, 520 360, 760 300 S 1180 150, 1460 60" />
              <path className={styles.p1} d="M-20 500 C 320 480, 560 400, 800 340 S 1210 190, 1460 100" />
            </svg>
          </div>
          <div className={`${styles.wrap} ${styles.heroGrid}`}>
            <div>
              <h1 id="hero-title" className={styles.heroTitle}>You don&apos;t have to face it alone.</h1>
              <p className={styles.lede}>
                A separation turns everything over at once. Our free guide walks you through{' '}
                <strong>the first 30 days, one week at a time</strong>. When you want to talk, we&apos;ll match you
                with someone who has been through it.
              </p>
            </div>
            <GuideForm />
          </div>
        </section>

        <section className={styles.inside} aria-labelledby="inside-title">
          <div className={styles.wrap}>
            <header className={styles.insideHead}>
              <h2 id="inside-title" className={styles.h2}>What&apos;s in the guide</h2>
              <p>Short, practical steps for each week. Nothing to read all at once.</p>
            </header>
            <ol className={styles.weeks}>
              {weeks.map((w, i) => (
                <li key={w.title}>
                  <span className={styles.wk}>Week {i + 1}</span>
                  <h3>{w.title}</h3>
                  <p>{w.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className={styles.how} aria-labelledby="how-title">
          <div className={`${styles.wrap} ${styles.howGrid}`}>
            <div className={styles.howIntro}>
              <h2 id="how-title" className={styles.h2}>Talk with someone who&apos;s been there</h2>
              <p>
                Friends mean well, but it helps to talk with someone who has lived through a separation themselves.
                MyAlongside matches you with a mentor who has.
              </p>
            </div>
            <div>
              <ol className={styles.steps}>
                {steps.map((s) => (
                  <li key={s.title}>
                    <div>
                      <h3>{s.title}</h3>
                      <p>{s.text}</p>
                    </div>
                  </li>
                ))}
              </ol>
              <ul className={styles.facts}>
                {facts.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
              {/* PROOF SLOT: add real member quotes here once you have written permission to use them.
                  Never use made-up testimonials (FTC rules). */}
            </div>
          </div>
        </section>

        <section className={styles.last} aria-labelledby="last-title">
          <div className={styles.wrap}>
            <div className={styles.lastBox}>
              <div>
                <h2 id="last-title" className={styles.h2}>Start with the guide</h2>
                <p>It&apos;s free, and you can read it tonight.</p>
              </div>
              <a className={`${styles.btn} ${styles.btnAuto}`} href="#get-guide">
                Get the free guide
              </a>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
