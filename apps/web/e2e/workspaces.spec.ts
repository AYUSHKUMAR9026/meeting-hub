import { expect, test } from '@playwright/test';
import { linkFromEmail } from './mailpit';

test('double submit creates one workspace and onboarding redirects existing members', async ({
  page,
}) => {
  const email = `workspace-${Date.now()}@example.test`;
  await page.goto('/sign-up');
  await page.getByLabel('Name', { exact: true }).fill('Workspace regression');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('correct-horse-battery-staple');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText(`We sent a verification link to ${email}`)).toBeVisible();
  await page.goto(await linkFromEmail(email, 'Verify your email'));
  await page.getByRole('link', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/\/onboarding$/);
  await page.getByLabel('Workspace name').fill('Double click project');
  const button = page.getByRole('button', { name: 'Create workspace' });
  await expect(button).toBeEnabled();
  // Dispatch in the same event turn to cover the gap before React commits pending state.
  await button.evaluate((element: HTMLButtonElement) => {
    element.click();
    element.click();
  });
  await expect(page).toHaveURL(/\/w\/double-click-project$/);
  const response = await page.request.get('/v1/workspaces');
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as { workspaces: { name: string }[] };
  expect(body.workspaces.filter((w) => w.name === 'Double click project')).toHaveLength(1);
  await page.goto('/onboarding');
  await expect(page).toHaveURL(/\/w\/double-click-project$/);
});
