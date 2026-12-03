import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { meetings, roomSessions, sql } from '@meeting-hub/db';
import { CapacityGate, CAPACITY_LOCK, reserveMinutes } from '../src/lib/capacity';
import { createTestApp, createUser, createWorkspace, type TestApp } from './support/harness';
let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t?.close();
});
it('excludes room admission while a heavy job holds a slot and releases after failure', async () => {
  const gate = new CapacityGate(t.deps.db.pool, 1);
  // Previous fixture rooms may be live: use an isolated session lock test regardless.
  const holder = await t.deps.db.pool.connect();
  try {
    await holder.query('select pg_advisory_lock_shared($1)', [CAPACITY_LOCK]);
    const locked = await t.deps.db.db.transaction((tx) =>
      tx.execute(sql`select pg_try_advisory_xact_lock(${CAPACITY_LOCK}) as ok`),
    );
    expect(locked.rows[0]?.ok).toBe(false);
  } finally {
    await holder.query('select pg_advisory_unlock_shared($1)', [CAPACITY_LOCK]);
    holder.release();
  }
  // Real application gate must defer when any room is live, without starting work.
  const owner = await createUser(t, 'capacity-owner');
  const ws = await createWorkspace(t, owner, 'Capacity');
  const [meeting] = await t.deps.db.db
    .insert(meetings)
    .values({ workspaceId: ws.id, title: 'Synthetic', occurredAt: new Date() })
    .returning();
  const [room] = await t.deps.db.db
    .insert(roomSessions)
    .values({ workspaceId: ws.id, meetingId: meeting!.id })
    .returning();
  let ran = false;
  try {
    expect(
      await gate.run(() => {
        ran = true;
        return Promise.resolve();
      }),
    ).toEqual({ busy: true });
    expect(ran).toBe(false);
  } finally {
    await t.deps.db.pool.query(
      "update room_sessions set ended_at=now(), end_reason='host_ended' where id=$1",
      [room!.id],
    );
  }
});
it('serializes monthly reservations and rejects oversubscription', async () => {
  const owner = await createUser(t, 'quota-owner');
  const ws = await createWorkspace(t, owner, 'Quota');
  const reserve = (id: string) =>
    t.deps.db.db.transaction((tx) => reserveMinutes(tx, ws.id, id, 60, 60));
  const results = await Promise.allSettled([reserve(randomUUID()), reserve(randomUUID())]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
});
