import { AsyncLocalStorage } from 'node:async_hooks';
import type { DbClient } from './db';
import type { Transaction } from './db';
import { sql } from '@meeting-hub/db';
import { ConflictError } from './errors';

export async function reserveMinutes(
  tx: Transaction,
  workspaceId: string,
  meetingId: string,
  minutes: number,
  limit: number,
) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${workspaceId},0))`);
  const month = new Date().toISOString().slice(0, 7);
  const used = await tx.execute(
    sql`select coalesce(sum(minutes),0)::int as total from minute_reservations where workspace_id=${workspaceId} and month=${month} and meeting_id<>${meetingId}`,
  );
  if (Number(used.rows[0]?.total) + minutes > limit)
    throw new ConflictError(
      'MONTHLY_MINUTES_EXCEEDED',
      'This workspace has used its monthly meeting allowance. Try again next month or ask the owner to adjust the allowance.',
    );
  await tx.execute(
    sql`insert into minute_reservations(workspace_id,meeting_id,month,minutes) values(${workspaceId},${meetingId},${month},${minutes}) on conflict(workspace_id,meeting_id,month) do update set minutes=greatest(minute_reservations.minutes,excluded.minutes)`,
  );
}

export const CAPACITY_LOCK = 110011;
const nested = new AsyncLocalStorage<boolean>();
/** Session locks survive no worker crash, and are shared by all API/worker processes. */
export class CapacityGate {
  constructor(
    private pool: DbClient['pool'],
    private slots: number,
  ) {}
  async run<T>(work: () => Promise<T>): Promise<{ busy: true } | { busy: false; value: T }> {
    if (nested.getStore()) return { busy: false, value: await work() };
    const client = await this.pool.connect();
    let shared = false;
    let slot: number | undefined;
    try {
      const result = await client.query<{ ok: boolean }>(
        'select pg_try_advisory_lock_shared($1) as ok',
        [CAPACITY_LOCK],
      );
      shared = result.rows[0]!.ok;
      if (!shared) return { busy: true };
      const live = await client.query('select 1 from room_sessions where ended_at is null limit 1');
      if (live.rowCount) return { busy: true };
      for (let i = 0; i < this.slots; i++) {
        const r = await client.query<{ ok: boolean }>('select pg_try_advisory_lock($1,$2) as ok', [
          CAPACITY_LOCK,
          i,
        ]);
        if (r.rows[0]!.ok) {
          slot = i;
          break;
        }
      }
      if (slot === undefined) return { busy: true };
      return { busy: false, value: await nested.run(true, work) };
    } finally {
      let broken = false;
      try {
        if (slot !== undefined)
          await client.query('select pg_advisory_unlock($1,$2)', [CAPACITY_LOCK, slot]);
        if (shared) await client.query('select pg_advisory_unlock_shared($1)', [CAPACITY_LOCK]);
      } catch {
        broken = true;
      }
      client.release(broken);
    }
  }
}
