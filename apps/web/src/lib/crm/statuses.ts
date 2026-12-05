// The stages a lead moves through. Shared by every CRM page.

export const STATUSES = [
  { id: 'new', label: 'New', hint: 'Downloaded the guide' },
  { id: 'nurturing', label: 'Nurturing', hint: 'Getting follow-up emails' },
  { id: 'trial_started', label: 'Trial started', hint: 'Signed up for the free 30 days' },
  { id: 'subscribed', label: 'Paying', hint: 'On the $5.99 plan' },
  { id: 'unsubscribed', label: 'Unsubscribed', hint: 'Opted out of emails' },
] as const;

export type StatusId = (typeof STATUSES)[number]['id'];

/** Columns on the pipeline board (unsubscribed is shown as a count, not a column). */
export const PIPELINE_STAGES: StatusId[] = ['new', 'nurturing', 'trial_started', 'subscribed'];

export const STATUS_IDS = STATUSES.map((s) => s.id) as StatusId[];

export function isStatus(v: unknown): v is StatusId {
  return typeof v === 'string' && (STATUS_IDS as string[]).includes(v);
}

export function statusLabel(id: string): string {
  return STATUSES.find((s) => s.id === id)?.label ?? id;
}

/** Order used when a status changes automatically: a lead only moves forward. */
export const STATUS_RANK: Record<StatusId, number> = {
  new: 0,
  nurturing: 1,
  trial_started: 2,
  subscribed: 3,
  unsubscribed: 4,
};
