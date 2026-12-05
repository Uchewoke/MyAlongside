// Small building blocks shared by the CRM pages.
import { changeStatus } from '@/lib/crm/actions';
import { STATUSES, statusLabel } from '@/lib/crm/statuses';
import styles from './crm.module.css';

const TZ = 'America/New_York';

export function fmtDate(d: Date): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: TZ, month: 'short', day: 'numeric', year: 'numeric' }).format(d);
}

export function fmtDateTime(d: Date): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(d);
}

export function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

export function StatusPill({ status }: { status: string }) {
  return <span className={`${styles.pill} ${styles[`s_${status}`] ?? ''}`}>{statusLabel(status)}</span>;
}

/** Status dropdown + button. Works without JavaScript. */
export function StatusForm({
  leadId,
  status,
  button = 'Move',
  compact = false,
}: {
  leadId: string;
  status: string;
  button?: string;
  compact?: boolean;
}) {
  const id = `status-${leadId}`;
  return (
    <form action={changeStatus} className={compact ? styles.moveForm : styles.statusForm}>
      <input type="hidden" name="leadId" value={leadId} />
      <label
        htmlFor={id}
        className="sr-only"
        style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}
      >
        Status
      </label>
      <select id={id} name="status" defaultValue={status} className={styles.select}>
        {STATUSES.map((s) => (
          <option key={s.id} value={s.id}>
            {s.label}
          </option>
        ))}
      </select>
      <button type="submit" className={`${styles.btn} ${styles.btnGhost} ${styles.btnSmall}`}>
        {button}
      </button>
    </form>
  );
}

/** Turns page searchParams (Next 14 object or Next 15+ promise) into plain strings. */
export async function readParams(
  sp:
    Promise<Record<string, string | string[] | undefined>> | Record<string, string | string[] | undefined> | undefined,
): Promise<Record<string, string>> {
  const raw = (await sp) ?? {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const val = Array.isArray(v) ? v[0] : v;
    if (typeof val === 'string' && val !== '') out[k] = val.slice(0, 200);
  }
  return out;
}
