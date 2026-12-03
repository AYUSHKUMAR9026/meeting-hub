import type { Transporter } from 'nodemailer';
import type { Redis } from './redis';
import { describe, expect, it, vi } from 'vitest';
import {
  activeEmailTransport,
  createMailer,
  emailTransportStartupLine,
  SmtpMailer,
  recordEmailFailure,
  withEmailDelivery,
  withEmailBudget,
  MemoryMailer,
} from './mailer';

const config = {
  NODE_ENV: 'test' as const,
  SMTP_HOST: 'smtp.example.test',
  SMTP_PORT: 465,
  SMTP_SECURE: true,
  SMTP_USER: 'private-user',
  SMTP_PASS: 'private-password',
  MAIL_FROM: 'test@example.test',
};
const message = { to: 'recipient@example.test', subject: 'test', text: 'private-body' };
describe('email delivery', () => {
  it('reports swallowed callbacks without leaking failures to another request', async () => {
    const failed = withEmailDelivery(() => {
      recordEmailFailure();
      return Promise.resolve('ignored');
    });
    const healthy = withEmailDelivery(() => Promise.resolve('ok'));
    await expect(failed).rejects.toMatchObject({ code: 'EMAIL_SEND_FAILED', status: 503 });
    await expect(healthy).resolves.toBe('ok');
  });
  it('delivers once using the mocked transport', async () => {
    const sendMail = vi.fn().mockResolvedValue({});
    const mailer = new SmtpMailer(config, { sendMail } as unknown as Transporter);
    await mailer.send(message);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail).toHaveBeenCalledWith({ from: config.MAIL_FROM, ...message });
  });
  it.each([
    ['EAUTH', 'authentication failed'],
    ['ECONNREFUSED', 'connection refused'],
    ['ETIMEDOUT', 'connection timed out'],
    ['rate', 'rate limited'],
  ])('sanitizes %s without logging secrets', async (code, reason) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const sendMail = vi.fn().mockRejectedValue(
        Object.assign(new Error('private-user private-password private-body'), {
          code,
          responseCode: code === 'rate' ? 421 : 500,
        }),
      );
      const mailer = new SmtpMailer(config, { sendMail } as unknown as Transporter);
      let failure: unknown;
      try {
        await mailer.send(message);
      } catch (err) {
        failure = err;
      }
      expect(failure).toMatchObject({ message: `Email could not be sent: ${reason}`, status: 503 });
      expect(String(failure)).not.toContain('private-');
      expect((failure as Error).cause).toBeUndefined();
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
  it('never opens a network transport in automated tests', () => {
    expect(() => new SmtpMailer(config)).toThrow('Network email disabled');
    expect(createMailer(config)).toHaveProperty('sent');
  });
  it('defaults to Mailpit without a remote SMTP host', () => {
    expect(activeEmailTransport({})).toBe('mailpit');
    expect(activeEmailTransport({ SMTP_HOST: 'smtp.gmail.com' })).toBe('smtp');
    expect(activeEmailTransport({ SMTP_HOST: 'localhost' })).toBe('smtp');
    expect(activeEmailTransport({ SMTP_HOST: 'smtp.gmail.com', EMAIL_TRANSPORT: 'mailpit' })).toBe(
      'mailpit',
    );
  });
  it('reports the selected transport without exposing authentication settings', () => {
    const line = emailTransportStartupLine({
      ...config,
      EMAIL_TRANSPORT: 'smtp',
      SMTP_HOST: 'smtp.gmail.com',
    });
    expect(line).toContain('email transport: smtp (smtp.gmail.com:465, from test@example.test)');
    expect(line).not.toContain('private-');
  });
  it('does not fall back to Mailpit when SMTP send fails', async () => {
    const sendMail = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('private detail'), { code: 'ECONNREFUSED' }));
    const mailer = new SmtpMailer(
      { ...config, EMAIL_TRANSPORT: 'smtp', SMTP_HOST: 'smtp.gmail.com' },
      { sendMail } as unknown as Transporter,
    );
    await expect(mailer.send(message)).rejects.toMatchObject({ code: 'EMAIL_SEND_FAILED' });
    expect(sendMail).toHaveBeenCalledTimes(1);
  });
});

describe('shared outgoing email budget', () => {
  it('shares the quota across callers and refuses delivery after exhaustion', async () => {
    const redis = {
      incr: vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(2),
      expire: vi.fn().mockResolvedValue(1),
    } as unknown as Redis;
    const sink = new MemoryMailer();
    const settings = { RATE_LIMIT_ENABLED: true, EMAIL_DAILY_LIMIT: 1 };
    await withEmailBudget(sink, settings, redis).send(message);
    await expect(withEmailBudget(sink, settings, redis).send(message)).rejects.toMatchObject({
      code: 'EMAIL_SEND_FAILED',
      status: 503,
    });
    expect(sink.sent).toHaveLength(1);
  });
  it('fails closed without exposing storage errors', async () => {
    const sink = new MemoryMailer();
    const redis = {
      incr: vi.fn().mockRejectedValue(new Error('private-storage-error')),
    } as unknown as Redis;
    await expect(
      withEmailBudget(sink, { RATE_LIMIT_ENABLED: true, EMAIL_DAILY_LIMIT: 1 }, redis).send(
        message,
      ),
    ).rejects.toMatchObject({
      code: 'EMAIL_SEND_FAILED',
      message: 'Email could not be sent: delivery failed',
    });
    expect(sink.sent).toHaveLength(0);
  });
});
