import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { linkFromEmail } from './mailpit';

// Never retain traces containing invitation IDs, verification links or session cookies.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });
const password = 'invitation-regression-password';

async function register(page: Page, name: string, email: string) {
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByText(`We sent a verification link to ${email}`)).toBeVisible();
  await page.goto(await linkFromEmail(email, 'Verify your email'));
  await expect(page.getByText("Your email is verified and you're signed in.")).toBeVisible();
  await page.getByRole('link', { name: 'Continue', exact: true }).click();
}

test('Mailpit invitations survive wrong-account switching, sign-up, verification and existing-user sign-in', async ({
  browser,
}) => {
  const run = randomUUID().slice(0, 8);
  const ownerEmail = `invite-owner-${run}@e2e.test`;
  const workspaceName = `Invitation regression ${run}`;
  const ownerContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  const network: { method: string; endpoint: string; status: number }[] = [];
  const capture = (page: Page) =>
    page.on('response', (response) => {
      if (/\/v1\/invitations\//.test(response.url()))
        network.push({
          method: response.request().method(),
          endpoint: new URL(response.url()).pathname.replace(
            /\/invitations\/[^/]+/,
            '/invitations/:id',
          ),
          status: response.status(),
        });
    });
  capture(owner);
  await owner.goto('/sign-up');
  await register(owner, 'Invitation Owner', ownerEmail);
  await owner.getByLabel('Workspace name').fill(workspaceName);
  await owner.getByRole('button', { name: 'Create workspace', exact: true }).click();
  await expect(owner.getByRole('heading', { name: workspaceName, exact: true })).toBeVisible();
  const workspacePath = new URL(owner.url()).pathname;
  await owner.goto(`${workspacePath}/meetings/new`);
  await expect(owner.getByText('You will be the host', { exact: true })).toBeVisible();
  await expect(
    owner.getByText('No other members yet. You can create this meeting alone.'),
  ).toBeVisible();
  await expect(owner.getByRole('checkbox', { name: /Invitation Owner/ })).toHaveCount(0);
  await expect(owner.getByLabel('Invite someone by email')).toBeVisible();
  await owner.goto(`${workspacePath}/settings/members`);

  await owner.route('**/v1/workspaces/*/invitations', async (route) => {
    if (route.request().method() === 'POST')
      await route.fulfill({
        status: 503,
        contentType: 'application/problem+json',
        body: JSON.stringify({ detail: 'Email could not be sent', code: 'EMAIL_SEND_FAILED' }),
      });
    else await route.continue();
  });
  await owner.getByLabel('Email', { exact: true }).fill(`failed-${run}@e2e.test`);
  await owner.getByRole('button', { name: 'Send invitation', exact: true }).click();
  await expect(owner.getByText('Email could not be sent', { exact: true })).toBeVisible();
  await owner.unroute('**/v1/workspaces/*/invitations');

  for (const existing of [false, true]) {
    const email = `invite-${existing ? 'existing' : 'new'}-${run}@e2e.test`;
    const recipientContext = await browser.newContext();
    const recipient = await recipientContext.newPage();
    capture(recipient);
    if (existing) {
      await recipient.goto('/sign-up');
      await register(recipient, 'Existing Recipient', email);
      expect(
        (
          await recipient.request.post('/api/auth/sign-out', {
            data: {},
            headers: { origin: new URL(recipient.url()).origin },
          })
        ).status(),
      ).toBe(200);
    }
    await owner.getByLabel('Email', { exact: true }).fill(email);
    await owner.getByRole('button', { name: 'Send invitation', exact: true }).click();
    await expect(
      owner.getByRole('row').filter({ hasText: email }).getByText('pending', { exact: true }),
    ).toBeVisible();
    const link = await linkFromEmail(email, 'invited you');
    const invitationPath = new URL(link).pathname;

    if (!existing) {
      // The same browser that sent the invitation is still the owner, not the recipient.
      expect(
        (
          await recipient.request.post('/api/auth/sign-in/email', {
            data: { email: ownerEmail, password },
            headers: { origin: new URL(owner.url()).origin },
          })
        ).status(),
      ).toBe(200);
      await recipient.goto(link);
      await expect(
        recipient.getByText(/Sign in or create an account with the email address that received/),
      ).toBeVisible();
      await expect(
        recipient.getByText(`Signed in as ${ownerEmail}.`, { exact: true }),
      ).toBeVisible();
      await recipient
        .getByRole('button', { name: 'Sign in with a different account', exact: true })
        .click();
      await expect(recipient.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
      expect(new URL(recipient.url()).searchParams.get('returnTo') === invitationPath).toBe(true);
    }

    await recipient.goto(link);
    expect(new URL(recipient.url()).searchParams.get('returnTo') === invitationPath).toBe(true);
    if (existing) {
      await recipient.getByLabel('Email', { exact: true }).fill(email);
      await recipient.getByLabel('Password', { exact: true }).fill(password);
      await recipient.getByRole('button', { name: 'Sign in', exact: true }).click();
    } else {
      await recipient.getByRole('link', { name: 'Create an account', exact: true }).click();
      await recipient.getByLabel('Name', { exact: true }).fill('New Recipient');
      await recipient.getByLabel('Email', { exact: true }).fill(email);
      await recipient.getByLabel('Password', { exact: true }).fill(password);
      await recipient.getByRole('button', { name: 'Create account', exact: true }).click();
      await expect(recipient.getByText(`We sent a verification link to ${email}`)).toBeVisible();
      // Exercise the formerly broken link before completing email verification.
      await recipient.getByRole('link', { name: 'Back to sign in', exact: true }).click();
      expect(new URL(recipient.url()).searchParams.get('returnTo') === invitationPath).toBe(true);
      await recipient.goto(await linkFromEmail(email, 'Verify your email'));
      await recipient.getByRole('link', { name: 'Continue', exact: true }).click();
    }
    await expect(
      recipient.getByRole('button', { name: `Join ${workspaceName}`, exact: true }),
    ).toBeVisible();
    expect(new URL(recipient.url()).pathname === invitationPath).toBe(true);
    await recipient.getByRole('button', { name: `Join ${workspaceName}`, exact: true }).click();
    await expect(recipient.getByTestId('my-role')).toHaveText('member');
    await owner.reload();
    await expect(owner.getByTestId(`member-${email}`)).toBeVisible();
    await recipient.goto(link);
    await expect(recipient.getByText(/You have already accepted this invitation/)).toBeVisible();
    await recipientContext.close();
  }
  expect(network.some((r) => r.method === 'GET' && r.status === 404)).toBe(true);
  expect(
    network.filter(
      (r) => r.method === 'POST' && r.endpoint.endsWith('/accept') && r.status === 200,
    ),
  ).toHaveLength(2);
  expect(network.some((r) => r.method === 'GET' && r.status === 409)).toBe(true);
  process.stdout.write(`Invitation network responses (IDs redacted): ${JSON.stringify(network)}\n`);
  await ownerContext.close();
});
