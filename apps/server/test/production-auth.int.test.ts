import { randomUUID } from 'node:crypto';
import { buildApp } from '../src/app';
import { expect, it } from 'vitest';
import { invitation } from '@meeting-hub/db';
import { createTestApp, createUser, createWorkspace, PASSWORD, call } from './support/harness';
const signup = (app: Awaited<ReturnType<typeof createTestApp>>, email: string) =>
  app.app.inject({
    method: 'POST',
    url: '/api/auth/sign-up/email',
    headers: { origin: app.deps.config.WEB_ORIGIN },
    payload: { email, name: 'Synthetic', password: PASSWORD },
  });
it('deletes an account after verifying its password and refuses workspace owners', async () => {
  const t = await createTestApp();
  try {
    const owner = await createUser(t, 'account-owner');
    await createWorkspace(t, owner, 'Deletion guard');
    expect(
      (
        await call(t, owner, {
          method: 'POST',
          url: '/api/auth/delete-user',
          payload: { password: PASSWORD },
        })
      ).statusCode,
    ).toBe(403);
    const disposable = await createUser(t, 'account-disposable');
    expect(
      (
        await call(t, disposable, {
          method: 'POST',
          url: '/api/auth/delete-user',
          payload: { password: PASSWORD },
        })
      ).statusCode,
    ).toBe(200);
    const result = await t.deps.db.pool.query('select 1 from "user" where id=$1', [
      disposable.userId,
    ]);
    expect(result.rowCount).toBe(0);
    expect((await call(t, disposable, { url: '/v1/me' })).statusCode).toBe(401);
  } finally {
    await t.close();
  }
});
it.each(['closed', 'invite_only'])(
  'refuses new accounts in %s mode without an invitation',
  async (mode) => {
    const t = await createTestApp({ SIGNUP_MODE: mode });
    try {
      expect((await signup(t, randomUUID() + '@example.test')).statusCode).toBe(403);
    } finally {
      await t.close();
    }
  },
);
it('allows invitation-bound account creation', async () => {
  const t = await createTestApp({ SIGNUP_MODE: 'open' });
  const invited = await createTestApp({ SIGNUP_MODE: 'invite_only' });
  try {
    const owner = await createUser(t, 'signup-owner');
    const ws = await createWorkspace(t, owner, 'Signup fixture');
    const email = randomUUID() + '@example.test';
    await t.deps.db.db.insert(invitation).values({
      id: randomUUID(),
      organizationId: ws.id,
      email,
      role: 'member',
      inviterId: owner.userId,
      expiresAt: new Date(Date.now() + 3600000),
    });
    expect((await signup(invited, email)).statusCode).toBe(200);
  } finally {
    await invited.close();
    await t.close();
  }
});
it('does not register development routes in production and protects readiness', async () => {
  const t = await createTestApp();
  // Isolate production route registration from provider networking; config guards have separate unit tests.
  const app = await buildApp({ ...t.deps, config: { ...t.deps.config, NODE_ENV: 'production' } });
  await app.ready();
  try {
    for (const path of ['/openapi.json', '/v1/system/flags'])
      expect((await app.inject(path)).statusCode).toBe(404);
    expect((await app.inject('/ready')).statusCode).toBe(401);
  } finally {
    await app.close();
    await t.close();
  }
});
it('fails closed when the email-send budget is exhausted', async () => {
  const t = await createTestApp({
    SIGNUP_MODE: 'open',
    EMAIL_DAILY_LIMIT: '1',
    RATE_LIMIT_ENABLED: 'true',
  });
  try {
    await t.deps.redis.del('meeting-hub:email:' + new Date().toISOString().slice(0, 10));
    expect((await signup(t, randomUUID() + '@example.test')).statusCode).toBe(200);
    expect((await signup(t, randomUUID() + '@example.test')).statusCode).toBe(503);
  } finally {
    await t.close();
  }
});
