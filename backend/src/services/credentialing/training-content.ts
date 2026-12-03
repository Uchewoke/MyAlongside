/**
 * Training module content (seeded by scripts/seed-training.ts).
 *
 * DRAFT CONTENT — must be reviewed by a qualified clinical/peer-support
 * trainer and counsel before launch (see docs/monetization/LAUNCH.md).
 * Bumping a module's `version` requires mentors to re-pass it.
 */

export interface QuizQuestion {
  id: string;
  prompt: string;
  options: string[];
  answerIndex: number;
}

export interface ModuleContent {
  key: string;
  title: string;
  tier: "CORE" | "ADVANCED" | "LIVE";
  lifeEventSlug?: string;
  version: number;
  lessons: { title: string; body: string }[];
  quiz: QuizQuestion[];
}

export const TRAINING_MODULES: ModuleContent[] = [
  {
    key: "core_role_scope",
    title: "Role and scope of peer support",
    tier: "CORE",
    version: 1,
    lessons: [
      { title: "What you are", body: "You are a peer: someone who lived through a similar life event and offers hope, perspective and practical encouragement from that experience. Your power is \"I've been there\", not expertise." },
      { title: "What you are not", body: "Peer support is not therapy, diagnosis, legal advice or financial advice. Don't tell anyone what their condition is, what their legal rights are, or what to do with their money. Share what worked for you and encourage them to talk to a licensed professional for those decisions." },
    ],
    quiz: [
      { id: "q1", prompt: "A mentee asks whether they should contest custody. What do you do?", options: ["Tell them what you would do legally", "Share your own experience of the process and suggest they speak with a family-law attorney", "Explain the custody laws in their state"], answerIndex: 1 },
      { id: "q2", prompt: "Which is within a peer mentor's scope?", options: ["Diagnosing depression", "Sharing how you coped with sleepless nights", "Recommending a medication"], answerIndex: 1 },
      { id: "q3", prompt: "Your role is grounded in:", options: ["Professional credentials", "Lived experience", "Legal training"], answerIndex: 1 },
    ],
  },
  {
    key: "core_boundaries",
    title: "Boundaries and self-disclosure",
    tier: "CORE",
    version: 1,
    lessons: [
      { title: "Healthy boundaries", body: "Keep all contact on MyAlongside. Don't exchange phone numbers or social media, lend money, meet in person, or start romantic relationships. Set response-time expectations and keep them." },
      { title: "Purposeful self-disclosure", body: "Share your story when it helps the mentee, briefly, then return the focus to them. Ask yourself: whose need does this disclosure meet?" },
    ],
    quiz: [
      { id: "q1", prompt: "A mentee asks for your personal phone number. You:", options: ["Share it so they can reach you in emergencies", "Kindly explain contact stays in the app and point them to 988/911 for emergencies", "Ignore the message"], answerIndex: 1 },
      { id: "q2", prompt: "Good self-disclosure is:", options: ["Long and detailed", "Brief and in service of the mentee", "Avoided entirely"], answerIndex: 1 },
      { id: "q3", prompt: "Which is a boundary violation?", options: ["Lending a mentee money", "Saying you reply within 24 hours", "Sharing a coping strategy"], answerIndex: 0 },
    ],
  },
  {
    key: "core_active_listening",
    title: "Active listening",
    tier: "CORE",
    version: 1,
    lessons: [
      { title: "Listen to understand", body: "Reflect back what you hear (\"It sounds like the evenings are the hardest\"), ask open questions, and resist jumping to fixes. Validation comes before advice." },
      { title: "In async chat", body: "Read the whole message before replying. Name the feeling, ask one open question, and keep replies readable. Silence can mean someone is thinking, not that they've left." },
    ],
    quiz: [
      { id: "q1", prompt: "Which is an open question?", options: ["Are you OK?", "What has this week been like for you?", "Did you sleep?"], answerIndex: 1 },
      { id: "q2", prompt: "Reflecting means:", options: ["Repeating their words exactly", "Summarizing what you heard, including the feeling", "Telling your own story"], answerIndex: 1 },
      { id: "q3", prompt: "Before offering ideas you should:", options: ["Validate what they're feeling", "Give three options", "Change the topic"], answerIndex: 0 },
    ],
  },
  {
    key: "core_confidentiality",
    title: "Confidentiality and anonymity",
    tier: "CORE",
    version: 1,
    lessons: [
      { title: "Keep it private", body: "What mentees share stays in MyAlongside. Never screenshot, repost or discuss identifiable details outside the platform. Mentees may stay anonymous: never try to find out who they are." },
      { title: "The limit of confidentiality", body: "Confidentiality ends when someone's safety is at risk. If a mentee may harm themselves or others, or a child or vulnerable adult is being harmed, you must escalate. Never promise to keep that kind of secret." },
    ],
    quiz: [
      { id: "q1", prompt: "A mentee asks you to promise you'll never tell anyone anything. You:", options: ["Promise", "Explain you'll keep things private except when someone's safety is at risk", "Refuse to talk"], answerIndex: 1 },
      { id: "q2", prompt: "A mentee chose to stay anonymous. You should:", options: ["Search for them online", "Respect it completely", "Ask for their full name"], answerIndex: 1 },
      { id: "q3", prompt: "Sharing a screenshot of a chat with a friend is:", options: ["Fine without names", "Never allowed", "Fine if the mentee is anonymous"], answerIndex: 1 },
    ],
  },
  {
    key: "core_crisis",
    title: "Crisis recognition and escalation",
    tier: "CORE",
    version: 1,
    lessons: [
      { title: "Recognize the signs", body: "Warning signs include talk of wanting to die or being a burden, saying goodbye, giving things away, a plan or means, sudden calm after deep distress, or someone describing violence at home. Take every mention seriously." },
      { title: "What to do right now", body: "Stay calm and stay with them. Ask directly: \"Are you thinking about killing yourself?\" (asking does not plant the idea). Share 988 — they can call or text 988 (Suicide & Crisis Lifeline) any time. If there is immediate danger, they should call 911. Press the in-app Escalate button so the MyAlongside safety team is alerted. Do not try to handle a crisis alone." },
      { title: "When to stop and hand off", body: "Peer support pauses during a crisis. Your job is to connect them with crisis help and the safety team, not to counsel them through it. Afterward, take care of yourself and use the debrief resources." },
    ],
    quiz: [
      { id: "q1", prompt: "A mentee writes \"everyone would be better off without me.\" First you:", options: ["Change the subject", "Ask directly if they are thinking about suicide, share 988 and press Escalate", "Wait for them to bring it up again"], answerIndex: 1 },
      { id: "q2", prompt: "The Suicide & Crisis Lifeline number is:", options: ["911", "988", "411"], answerIndex: 1 },
      { id: "q3", prompt: "Someone says they're in immediate danger right now. They should:", options: ["Call 911", "Wait for your next reply", "Book a live session"], answerIndex: 0 },
      { id: "q4", prompt: "After escalating, you should:", options: ["Keep counseling them yourself", "Let the safety team and crisis services lead, and look after yourself", "Close the chat"], answerIndex: 1 },
    ],
  },
  {
    key: "core_mandated_reporting",
    title: "Mandated-reporting awareness",
    tier: "CORE",
    version: 1,
    lessons: [
      { title: "Why it matters", body: "Laws on reporting suspected abuse or neglect of children, elders or dependent adults vary by state and by profession. Some mentors may be mandated reporters because of their day job or license." },
      { title: "What MyAlongside expects", body: "If a mentee discloses that a child or vulnerable adult is being harmed, always press Escalate. The safety team decides on and makes any required reports. If you are personally a mandated reporter, follow your own legal duty too. (Placeholder pending legal review.)" },
    ],
    quiz: [
      { id: "q1", prompt: "A mentee mentions their child is being hurt at home. You:", options: ["Keep it confidential", "Press Escalate so the safety team can act", "Investigate yourself"], answerIndex: 1 },
      { id: "q2", prompt: "Reporting rules:", options: ["Are the same everywhere", "Vary by state and profession", "Never apply to peers"], answerIndex: 1 },
      { id: "q3", prompt: "Who decides on platform reports?", options: ["The mentee", "The MyAlongside safety team", "Nobody"], answerIndex: 1 },
    ],
  },
  {
    key: "core_cultural_humility",
    title: "Cultural humility",
    tier: "CORE",
    version: 1,
    lessons: [
      { title: "Their story, not yours", body: "Your experience is one version of the event. Culture, faith, money, race, gender, sexuality and family shape how someone lives it. Stay curious and avoid assumptions." },
      { title: "Practice", body: "Ask how they see their situation and what matters to them. If you get something wrong, acknowledge it simply and adjust." },
    ],
    quiz: [
      { id: "q1", prompt: "Cultural humility means:", options: ["Being an expert on every culture", "Staying curious and not assuming", "Avoiding difficult topics"], answerIndex: 1 },
      { id: "q2", prompt: "You made an assumption that upset a mentee. You:", options: ["Defend it", "Acknowledge it and adjust", "End the match"], answerIndex: 1 },
      { id: "q3", prompt: "Your own divorce experience is:", options: ["The template for everyone", "One perspective among many", "Irrelevant"], answerIndex: 1 },
    ],
  },
  {
    key: "core_self_care",
    title: "Self-care and burnout",
    tier: "CORE",
    version: 1,
    lessons: [
      { title: "Notice the signs", body: "Dreading messages, numbness, irritability, or your own old pain resurfacing are signs to slow down. Caps on active mentees exist to protect you." },
      { title: "Protect your capacity", body: "Set availability, take breaks (you can pause new matches), debrief after hard conversations, and use your own supports." },
    ],
    quiz: [
      { id: "q1", prompt: "Your own grief resurfaces after a hard chat. You:", options: ["Ignore it", "Pause new matches and use your supports", "Take on more mentees"], answerIndex: 1 },
      { id: "q2", prompt: "Mentee caps exist to:", options: ["Limit earnings", "Protect quality and prevent burnout", "Punish mentors"], answerIndex: 1 },
      { id: "q3", prompt: "A sign of burnout is:", options: ["Dreading new messages", "Enjoying conversations", "Taking breaks"], answerIndex: 0 },
    ],
  },
  {
    key: "adv_trauma_informed",
    title: "Trauma-informed peer support",
    tier: "ADVANCED",
    version: 1,
    lessons: [
      { title: "Principles", body: "Safety, trustworthiness, choice, collaboration and empowerment. Let mentees set the pace and decide what to share. Avoid pushing for details of painful events." },
      { title: "In practice", body: "Offer choices (\"Would it help to talk about that, or would you rather focus on this week?\"), explain what you're doing, and notice signs of overwhelm." },
    ],
    quiz: [
      { id: "q1", prompt: "A trauma-informed mentor:", options: ["Asks for every detail", "Lets the mentee set the pace", "Pushes through discomfort"], answerIndex: 1 },
      { id: "q2", prompt: "Offering choices supports:", options: ["Empowerment", "Dependency", "Speed"], answerIndex: 0 },
      { id: "q3", prompt: "Signs of overwhelm call for:", options: ["Slowing down and checking in", "More questions", "Ending the chat abruptly"], answerIndex: 0 },
    ],
  },
  {
    key: "adv_divorce_separation",
    title: "Life event: divorce and separation",
    tier: "ADVANCED",
    lifeEventSlug: "divorce",
    version: 1,
    lessons: [
      { title: "Common experiences", body: "Grief for the relationship and the imagined future, co-parenting stress, money worries, identity shifts and loneliness, often all at once and in waves." },
      { title: "Staying in scope", body: "Share how you coped with logistics and feelings. Refer custody, settlement and legal-process questions to an attorney or mediator, and money decisions to a financial professional." },
    ],
    quiz: [
      { id: "q1", prompt: "A mentee asks how to split retirement accounts. You:", options: ["Explain the tax rules", "Share how you found a good financial advisor and suggest they consult one", "Say it doesn't matter"], answerIndex: 1 },
      { id: "q2", prompt: "Grief after divorce:", options: ["Is unusual", "Often comes in waves", "Means they made a mistake"], answerIndex: 1 },
      { id: "q3", prompt: "Co-parenting conflict is a good topic for:", options: ["Sharing what helped you, within scope", "Legal advice", "Taking sides"], answerIndex: 0 },
    ],
  },
  {
    key: "adv_mentor_switch",
    title: "Handling a mentor switch gracefully",
    tier: "ADVANCED",
    version: 1,
    lessons: [
      { title: "It's not personal", body: "Mentees can switch anytime: fit matters more than anything. If they switch, thank them, wish them well, and never pressure them to stay." },
      { title: "Handing off", body: "If you need to step back, say so kindly and early. MyAlongside will help them find a new mentor. Never share their story with the next mentor yourself." },
    ],
    quiz: [
      { id: "q1", prompt: "A mentee switches mentors. You:", options: ["Ask them to reconsider", "Thank them and wish them well", "Message them later"], answerIndex: 1 },
      { id: "q2", prompt: "Their next mentor should learn their story from:", options: ["You", "The mentee, if and when they choose", "Your notes"], answerIndex: 1 },
      { id: "q3", prompt: "If you need to step back you should:", options: ["Go quiet", "Tell them kindly and early", "Hand them your contact details"], answerIndex: 1 },
    ],
  },
  {
    key: "live_running_session",
    title: "Running a 45-minute session",
    tier: "LIVE",
    version: 1,
    lessons: [
      { title: "Structure", body: "Check in (5 min), agree on a focus (5), explore (25), summarize and agree on one next step (10). Start and end on time." },
      { title: "Presence", body: "Quiet space, camera at eye level for video, notifications off. Remind them of the disclaimer and crisis resources at the first session." },
    ],
    quiz: [
      { id: "q1", prompt: "A session should end with:", options: ["A summary and one next step", "Homework lists", "Your story"], answerIndex: 0 },
      { id: "q2", prompt: "Sessions are:", options: ["Open-ended", "45 minutes, starting and ending on time", "As long as needed"], answerIndex: 1 },
      { id: "q3", prompt: "At the first session you remind them of:", options: ["Your credentials", "The peer-support disclaimer and crisis resources", "Pricing"], answerIndex: 1 },
    ],
  },
  {
    key: "live_documentation",
    title: "Documentation basics",
    tier: "LIVE",
    version: 1,
    lessons: [
      { title: "What to record", body: "Confirm the session in the app with the actual minutes. Keep any notes factual and minimal, in the app only. No diagnoses, no opinions about the mentee." },
      { title: "What not to record", body: "Never keep notes outside MyAlongside, and never record audio or video of a session." },
    ],
    quiz: [
      { id: "q1", prompt: "Session notes should be:", options: ["Factual and minimal, in the app", "Detailed and kept on your laptop", "Shared with family"], answerIndex: 0 },
      { id: "q2", prompt: "Recording a session is:", options: ["Allowed with a good reason", "Never allowed", "Required"], answerIndex: 1 },
      { id: "q3", prompt: "After a session you confirm:", options: ["The actual minutes in the app", "Nothing", "The mentee's legal name"], answerIndex: 0 },
    ],
  },
  {
    key: "live_session_safety",
    title: "Session safety",
    tier: "LIVE",
    version: 1,
    lessons: [
      { title: "Before and during", body: "Know the mentee's general location only if they choose to share it for safety. If a crisis emerges on a call, stay on the line, share 988, encourage 911 for immediate danger, and press Escalate." },
      { title: "Ending safely", body: "If a session becomes abusive or unsafe for you, you may end it, then report it. Your safety matters too." },
    ],
    quiz: [
      { id: "q1", prompt: "A crisis emerges during a call. You:", options: ["Hang up", "Stay on, share 988 / 911 and press Escalate", "Reschedule"], answerIndex: 1 },
      { id: "q2", prompt: "A mentee becomes abusive. You may:", options: ["End the session and report it", "Endure it", "Argue back"], answerIndex: 0 },
      { id: "q3", prompt: "Location information is:", options: ["Required", "Only shared if the mentee chooses", "Looked up by the mentor"], answerIndex: 1 },
    ],
  },
];

/** Grade a quiz submission server-side. Unanswered questions count as wrong. */
export function gradeQuiz(quiz: QuizQuestion[], answers: Record<string, number>): { scorePercent: number; correct: number; total: number } {
  const total = quiz.length;
  const correct = quiz.filter((q) => answers[q.id] === q.answerIndex).length;
  return { scorePercent: total ? Math.floor((correct / total) * 100) : 0, correct, total };
}

/** Questions as sent to the browser: no answers. */
export function publicQuiz(quiz: QuizQuestion[]) {
  return quiz.map(({ id, prompt, options }) => ({ id, prompt, options }));
}

// ── Agreements & disclosures (PLACEHOLDERS pending legal review) ──────────────

export const AGREEMENTS: Record<string, { title: string; body: string }> = {
  mentor_agreement: {
    title: "Independent Mentor Agreement (PLACEHOLDER — pending legal review)",
    body:
      "PLACEHOLDER TEXT — NOT FOR PRODUCTION USE UNTIL REVIEWED BY COUNSEL.\n\n" +
      "1. Relationship. You provide peer support as an independent contractor, not an employee, agent or partner of MyAlongside. You control how and when you mentor within platform rules.\n" +
      "2. Scope. Peer support only: no therapy, diagnosis, legal or financial advice.\n" +
      "3. Pay. Paid levels earn under the published Mentor Pay rules, paid via Stripe Connect. You are responsible for your own taxes; Stripe collects tax information and issues 1099s where required.\n" +
      "4. Conduct and confidentiality. You agree to the Code of Conduct and to keep mentee information confidential except where safety requires escalation.\n" +
      "5. Termination. Either party may end this agreement at any time.",
  },
  code_of_conduct: {
    title: "Code of Conduct (PLACEHOLDER — pending legal review)",
    body:
      "PLACEHOLDER TEXT.\n\n" +
      "- Keep all contact on MyAlongside. No money, gifts, romance or in-person meetings.\n" +
      "- Stay in scope; refer out for clinical, legal and financial questions.\n" +
      "- Escalate any risk of harm immediately using the in-app Escalate button; share 988 and 911.\n" +
      "- Respect anonymity and confidentiality.\n" +
      "- No discrimination, harassment or proselytizing.",
  },
  fcra_disclosure: {
    title: "Background Check Disclosure (PLACEHOLDER — FCRA, pending legal review)",
    body:
      "PLACEHOLDER — counsel must supply the final standalone FCRA disclosure and state notices.\n\n" +
      "MyAlongside may obtain a consumer report (background check) about you from a consumer reporting agency for the purpose of evaluating you as an independent mentor. You will be given the agency's name and contact information, and you can request a copy of the report.",
  },
  fcra_authorization: {
    title: "Background Check Authorization (PLACEHOLDER)",
    body: "PLACEHOLDER — I authorize MyAlongside to obtain a consumer report about me for the purpose described in the separate disclosure.",
  },
};
