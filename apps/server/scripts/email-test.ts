import { loadConfigOrExit } from '../src/lib/config';
import { activeEmailTransport, createMailer, emailError } from '../src/lib/mailer';

if (process.env.CI || process.env.VITEST || process.env.NODE_ENV === 'test') {
  process.stderr.write('Email test is disabled in automated tests and CI.\n');
  process.exit(1);
}
const address = process.argv[2];
if (!address || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
  process.stderr.write('Provide a valid recipient address.\n');
  process.exit(1);
}
const config = loadConfigOrExit();
if (activeEmailTransport(config) !== 'smtp') {
  process.stderr.write('Not sent: configure SMTP to verify real email delivery.\n');
  process.exit(1);
}
const mailer = createMailer(config);
try {
  await mailer.verify?.();
  await mailer.send({
    to: address,
    subject: 'Meeting Hub email test',
    text: 'Email delivery is working.',
  });
  process.stdout.write('Sent via SMTP; server accepted the test message.\n');
} catch (err) {
  process.stderr.write(`${emailError(err).message}\n`);
  process.exitCode = 1;
} finally {
  mailer.close();
}
