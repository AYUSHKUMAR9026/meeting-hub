import { loadConfigOrExit } from '../src/lib/config';
import { createMailer, emailError } from '../src/lib/mailer';

if (process.env.CI || process.env.VITEST || process.env.NODE_ENV === 'test') {
  process.stderr.write('Email test is disabled in automated tests and CI.\n');
  process.exit(1);
}
const address = process.argv[2];
if (!address || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
  process.stderr.write('Provide a valid recipient address.\n');
  process.exit(1);
}
const mailer = createMailer(loadConfigOrExit());
try {
  await mailer.send({
    to: address,
    subject: 'Meeting Hub email test',
    text: 'Email delivery is working.',
  });
  process.stdout.write('Success\n');
} catch (err) {
  process.stderr.write(`${emailError(err).message}\n`);
  process.exitCode = 1;
} finally {
  mailer.close();
}
