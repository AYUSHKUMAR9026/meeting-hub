import type { Transporter } from 'nodemailer';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SmtpMailer } from '../src/lib/mailer';
import {
  call,
  createTestApp,
  createUser,
  createWorkspace,
  PASSWORD,
  type Session,
  type TestApp,
  uniqueEmail,
} from './support/harness';

let t: TestApp;
let owner: Session;
let workspaceId: string;
let unverifiedEmail: string;
beforeAll(async () => {
  t = await createTestApp();
  owner = await createUser(t, 'smtp-owner');
  workspaceId = (await createWorkspace(t, owner, 'SMTP regression')).id;
  unverifiedEmail = uniqueEmail('smtp-unverified');
  const signup = await call(t, null, {
    method: 'POST',
    url: '/api/auth/sign-up/email',
    payload: { email: unverifiedEmail, name: 'SMTP pending user', password: PASSWORD },
  });
  expect(signup.statusCode).toBe(200);
});
afterAll(() => t?.close());

describe('mocked SMTP across API delivery paths', () => {
  it.each(['EAUTH', 'ECONNREFUSED', 'ETIMEDOUT'])(
    'surfaces %s for invitations, verification and password reset',
    async (code) => {
      const transport = {
        sendMail: vi
          .fn()
          .mockRejectedValue(Object.assign(new Error('smtp-private-credential'), { code })),
      } as unknown as Transporter;
      const smtp = new SmtpMailer(t.deps.config, transport);
      const spy = vi.spyOn(t.mailer, 'send').mockImplementation((message) => smtp.send(message));
      try {
        const requests = [
          {
            session: owner,
            url: `/v1/workspaces/${workspaceId}/invitations`,
            payload: { email: uniqueEmail('smtp-recipient'), role: 'member' },
          },
          {
            session: null,
            url: '/api/auth/send-verification-email',
            payload: { email: unverifiedEmail },
          },
          {
            session: null,
            url: '/api/auth/request-password-reset',
            payload: { email: owner.email },
          },
          {
            session: null,
            url: '/api/auth/sign-up/email',
            payload: {
              email: uniqueEmail('smtp-signup'),
              name: 'Delivery failure',
              password: PASSWORD,
            },
          },
        ];
        for (const request of requests) {
          const result = await call(t, request.session, {
            method: 'POST',
            url: request.url,
            payload: request.payload,
          });
          if (request.url.endsWith('/invitations')) {
            expect(result.statusCode).toBe(201);
            expect(result.json()).toMatchObject({ deliveryStatus: 'not_sent' });
            continue;
          }
          expect(result.statusCode).toBe(503);
          expect(
            result.json<{ detail: string }>().detail.startsWith('Email could not be sent'),
          ).toBe(true);
        }
        expect(JSON.stringify(t.logLines).includes('smtp-private-credential')).toBe(false);
      } finally {
        spy.mockRestore();
      }
    },
  );
  it('returns success only after the mocked SMTP transport accepts the invitation', async () => {
    const sendMail = vi.fn().mockResolvedValue({});
    const smtp = new SmtpMailer(t.deps.config, { sendMail } as unknown as Transporter);
    const spy = vi.spyOn(t.mailer, 'send').mockImplementation((message) => smtp.send(message));
    try {
      const result = await call(t, owner, {
        method: 'POST',
        url: `/v1/workspaces/${workspaceId}/invitations`,
        payload: { email: uniqueEmail('smtp-success'), role: 'member' },
      });
      expect(result.statusCode).toBe(201);
      expect(sendMail).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});
