/** Append-only audit trail for privileged mutations, keyed by request correlation id. */
import { type Db, fromDbTime, newId } from "./db";

/** One audit entry to record. */
export interface AuditEntry {
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  before?: unknown;
  after?: unknown;
  correlationId: string;
  ip?: string | null;
}

/** Keys whose values are replaced before persisting state snapshots. */
const REDACTED = /pass(word)?|secret|token|hash|key$/i;

/** Deep-copies a snapshot with secret-looking fields masked. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, REDACTED.test(k) ? "[redacted]" : redact(v)]),
    );
  return value;
}

const snapshot = (value: unknown) => (value === undefined ? null : JSON.stringify(redact(value)));

/** Writes an audit entry. */
export async function audit(db: Db, entry: AuditEntry): Promise<void> {
  await db.sql`
    INSERT INTO audit_logs (id, actor_user_id, action, resource_type, resource_id, before_state, after_state, correlation_id, ip)
    VALUES (${newId()}, ${entry.actorUserId}, ${entry.action}, ${entry.resourceType}, ${entry.resourceId ?? null},
            ${snapshot(entry.before)}, ${snapshot(entry.after)}, ${entry.correlationId}, ${entry.ip ?? null})`;
}

/** Audit row as returned to the panel. */
export interface AuditRecord {
  id: string;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  before: unknown;
  after: unknown;
  correlationId: string;
  ip: string | null;
  createdAt: string | null;
}

/** Lists the newest audit entries, optionally filtered by resource type. */
export async function listAudit(
  db: Db,
  opts: { resourceType?: string | undefined; limit: number; offset: number },
) {
  const filter = opts.resourceType ? db.sql`WHERE resource_type = ${opts.resourceType}` : db.sql``;
  const rows: Record<string, unknown>[] = await db.sql`
    SELECT * FROM audit_logs ${filter} ORDER BY created_at DESC, id DESC LIMIT ${opts.limit} OFFSET ${opts.offset}`;
  return rows.map(
    (r): AuditRecord => ({
      id: String(r.id),
      actorUserId: (r.actor_user_id as string | null) ?? null,
      action: String(r.action),
      resourceType: String(r.resource_type),
      resourceId: (r.resource_id as string | null) ?? null,
      before: r.before_state ? JSON.parse(String(r.before_state)) : null,
      after: r.after_state ? JSON.parse(String(r.after_state)) : null,
      correlationId: String(r.correlation_id),
      ip: (r.ip as string | null) ?? null,
      createdAt: fromDbTime(r.created_at),
    }),
  );
}
