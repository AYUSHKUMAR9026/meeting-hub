import { AsyncLocalStorage } from 'node:async_hooks';
import nodemailer, { type Transporter } from 'nodemailer';

import type { Config } from './config';
import type { Redis } from './redis';
import { AppError } from './errors';

export interface MailMessage {
  to: string;
  subject: string;
  /** Plain-text body; always sent. */
  text: string;
  html?: string;
}

/** Outgoing email. SMTP today (Mailpit locally); a production provider comes later. */
export interface Mailer {
  verify?(): Promise<unknown>;
  send(message: MailMessage): Promise<void>;
  close(): void;
}

export class SmtpMailer implements Mailer {
  private readonly transport: Transporter;
  private readonly from: string;

  constructor(
    config: Pick<
      Config,
      | 'SMTP_HOST'
      | 'SMTP_PORT'
      | 'SMTP_SECURE'
      | 'SMTP_USER'
      | 'SMTP_PASSWORD'
      | 'MAIL_FROM'
      | 'SMTP_PASS'
      | 'EMAIL_FROM'
      | 'EMAIL_TRANSPORT'
      | 'NODE_ENV'
    >,
    transport?: Transporter,
  ) {
    if (
      !transport &&
      (config.NODE_ENV === 'test' ||
        process.env.VITEST ||
        (process.env.CI && activeEmailTransport(config) !== 'mailpit'))
    )
      throw new Error('Network email disabled in tests and CI');
    this.transport =
      transport ??
      nodemailer.createTransport({
        host: activeEmailTransport(config) === 'mailpit' ? '127.0.0.1' : config.SMTP_HOST,
        port:
          config.SMTP_PORT === 587 && activeEmailTransport(config) === 'mailpit'
            ? 1025
            : config.SMTP_PORT,
        secure: activeEmailTransport(config) === 'mailpit' ? false : config.SMTP_SECURE,
        requireTLS: activeEmailTransport(config) === 'smtp' && !config.SMTP_SECURE,
        connectionTimeout: 2000,
        greetingTimeout: 2000,
        socketTimeout: 2000,
        ...(activeEmailTransport(config) === 'smtp' && config.SMTP_USER
          ? { auth: { user: config.SMTP_USER, pass: config.SMTP_PASS ?? config.SMTP_PASSWORD } }
          : {}),
      });
    this.from = config.EMAIL_FROM ?? config.MAIL_FROM;
  }

  async verify() {
    try {
      return await this.transport.verify();
    } catch (err) {
      throw emailError(err);
    }
  }

  async send(message: MailMessage): Promise<void> {
    try {
      await this.transport.sendMail({ from: this.from, ...message });
    } catch (err) {
      throw emailError(err);
    }
  }

  close(): void {
    this.transport.close();
  }
}

/** Keeps messages in memory. For tests. */
export class MemoryMailer implements Mailer {
  readonly sent: MailMessage[] = [];

  send(message: MailMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }

  close(): void {}

  /** Most recent message to `to`, or undefined. */
  lastTo(to: string): MailMessage | undefined {
    return this.sent.findLast((m) => m.to === to);
  }
}

export function activeEmailTransport(config: Pick<Config, 'EMAIL_TRANSPORT' | 'SMTP_HOST'>) {
  return config.EMAIL_TRANSPORT ?? (config.SMTP_HOST ? 'smtp' : 'mailpit');
}

export function emailTransportStartupLine(
  config: Pick<Config, 'EMAIL_TRANSPORT' | 'SMTP_HOST' | 'SMTP_PORT' | 'EMAIL_FROM' | 'MAIL_FROM'>,
) {
  const transport = activeEmailTransport(config);
  const host = transport === 'mailpit' ? '127.0.0.1' : config.SMTP_HOST;
  return `email transport: ${transport} (${host}:${config.SMTP_PORT}, from ${config.EMAIL_FROM ?? config.MAIL_FROM})`;
}

export function emailError(err: unknown) {
  if (err instanceof AppError && err.code === 'EMAIL_SEND_FAILED') return err;
  const e = (err && typeof err === 'object' ? err : {}) as { code?: string; responseCode?: number };
  const reason =
    e.code === 'EAUTH'
      ? 'authentication failed'
      : e.code === 'ECONNREFUSED'
        ? 'connection refused'
        : e.code === 'ETIMEDOUT' || e.code === 'ESOCKET'
          ? 'connection timed out'
          : e.responseCode === 421 || e.responseCode === 450 || e.responseCode === 454
            ? 'rate limited'
            : 'delivery failed';
  return new AppError('EMAIL_SEND_FAILED', `Email could not be sent: ${reason}`, {
    status: 503,
    expose: true,
  });
}

/** Development sink: deliberately never logs message contents. */
class LogMailer implements Mailer {
  send(): Promise<void> {
    return Promise.resolve();
  }
  close() {}
}

export function createMailer(config: ConstructorParameters<typeof SmtpMailer>[0]): Mailer {
  if (config.NODE_ENV === 'test' || process.env.VITEST) return new MemoryMailer();
  if (process.env.CI && activeEmailTransport(config) !== 'mailpit')
    throw new Error('Real SMTP disabled in CI');
  return activeEmailTransport(config) === 'log' ? new LogMailer() : new SmtpMailer(config);
}

// Better Auth suppresses callback errors; keep failure state scoped to this request.
const deliveryState = new AsyncLocalStorage<{ failed: boolean }>();
export function recordEmailFailure() {
  const state = deliveryState.getStore();
  if (state) state.failed = true;
}
export function withEmailDelivery<T>(operation: () => Promise<T>): Promise<T> {
  const state = { failed: false };
  return deliveryState.run(state, async () => {
    const result = await operation();
    if (state.failed)
      throw new AppError('EMAIL_SEND_FAILED', 'Email could not be sent', {
        status: 503,
        expose: true,
      });
    return result;
  });
}

/** One shared budget covers auth, invitations and any other outgoing mail. */
export function withEmailBudget(
  mailer: Mailer,
  config: Pick<Config, 'RATE_LIMIT_ENABLED' | 'EMAIL_DAILY_LIMIT'>,
  redis: Redis,
): Mailer {
  if (!config.RATE_LIMIT_ENABLED) return mailer;
  return {
    ...(mailer.verify ? { verify: () => mailer.verify!() } : {}),
    close: () => mailer.close(),
    async send(message) {
      try {
        const key = 'meeting-hub:email:' + new Date().toISOString().slice(0, 10);
        const count = await redis.incr(key);
        await redis.expire(key, 172800, 'NX');
        if (count > config.EMAIL_DAILY_LIMIT) {
          throw Object.assign(new Error('Daily email limit reached'), { responseCode: 450 });
        }
        await mailer.send(message);
      } catch (error) {
        throw emailError(error);
      }
    },
  };
}
