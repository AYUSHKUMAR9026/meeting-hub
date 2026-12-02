import { test, expect } from '@playwright/test';
import { linkFromEmail } from './mailpit';
import { wavFixture } from './fixtures';
import { pdfText } from './pdf';
import type { MeetingDocumentResponse, TranscriptPage } from '@meeting-hub/contracts';

test.use({ trace: 'off' });
test('two known speakers appear on the dashboard and the saved PDF', async ({ page }) => {
  const run = Date.now().toString(36),
    email = `dashboard-${run}@e2e.test`;
  await page.goto('/sign-up');
  await page.getByLabel('Name').fill('Ayush');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('dashboard-test-password');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('We sent a verification link', { exact: false })).toBeVisible();
  await page.goto(await linkFromEmail(email, 'Verify your email'));
  await page.getByRole('link', { name: 'Continue' }).click();
  await page.getByLabel('Name').fill(`Dashboard ${run}`);
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page).toHaveURL(/\/w\//, { timeout: 60000 });
  const base = new URL(page.url()).pathname;
  const workspaces = (await (await page.request.get('/v1/workspaces')).json()) as {
    workspaces: { id: string; slug: string }[];
  };
  const workspace = workspaces.workspaces.find((w) => base.endsWith(w.slug))!;
  const origin = new URL(page.url()).origin;
  const settings = await page.request.patch(`/v1/workspaces/${workspace.id}`, {
    headers: { origin },
    data: { settings: { contentRetention: 'keep_transcript' } },
  });
  expect(settings.status()).toBe(200);
  await page.goto(`${base}/meetings/new`);
  await page.getByRole('button', { name: 'Upload a recording', exact: true }).click();
  await page.getByLabel('Title').fill('Two speaker project review');
  await page.getByLabel('Recording file').setInputFiles({
    name: 'two-speakers.wav',
    mimeType: 'audio/wav',
    buffer: wavFixture(1024 * 1024),
  });
  await page.getByRole('checkbox', { name: /agreed to be recorded/ }).check();
  await page.getByRole('button', { name: 'Create and upload' }).click();
  await expect(page).toHaveURL(/\/m\/[0-9a-f-]{36}$/, { timeout: 60000 });
  const meetingId = new URL(page.url()).pathname.split('/').at(-1)!;
  await expect(page.getByTestId('meeting-status')).toHaveText('Ready', { timeout: 120000 });
  const transcript = (await (
    await page.request.get(`/v1/meetings/${meetingId}/transcript`)
  ).json()) as TranscriptPage;
  expect(transcript.speakers.length).toBe(2);
  const lastSpeakerId = transcript.segments.at(-1)!.speakerId;
  for (const speaker of transcript.speakers) {
    const renamed = await page.request.patch(
      `/v1/meetings/${meetingId}/transcript/speakers/${speaker.id}`,
      {
        headers: { origin },
        data: { displayName: speaker.id === lastSpeakerId ? 'Priya' : 'Ayush' },
      },
    );
    expect(renamed.status()).toBe(200);
  }
  const initial = (await (
    await page.request.get(`/v1/meetings/${meetingId}/document`)
  ).json()) as MeetingDocumentResponse;
  const reprocess = await page.request.post(`/v1/meetings/${meetingId}/runs`, {
    headers: { origin },
    data: { fromStep: 'analyze' },
  });
  expect(reprocess.status()).toBe(202);
  await expect
    .poll(
      async () => {
        const doc = (await (
          await page.request.get(`/v1/meetings/${meetingId}/document`)
        ).json()) as MeetingDocumentResponse;
        return (
          doc.document?.id !== initial.document?.id &&
          doc.document?.decisions[0]?.statedBy?.length === 1 &&
          doc.document?.actionItems[0]?.statedBy?.length === 1
        );
      },
      { timeout: 120000 },
    )
    .toBe(true);
  const doc = (await (
    await page.request.get(`/v1/meetings/${meetingId}/document`)
  ).json()) as MeetingDocumentResponse;
  const action = doc.document!.actionItems[0]!;
  expect(
    (
      await page.request.patch(`/v1/meetings/${meetingId}/action-items/${action.id}`, {
        headers: { origin },
        data: { status: 'done', category: 'Engineering' },
      })
    ).status(),
  ).toBe(200);
  await expect
    .poll(
      async () => {
        const response = await page.request.get(`/v1/meetings/${meetingId}/pdf`);
        if (!response.ok()) return false;
        const text = await pdfText(await response.body());
        return text.includes('Ayush:') && text.includes('Priya:');
      },
      { timeout: 120000 },
    )
    .toBe(true);
  await page.goto(`${base}/progress`);
  await expect(page).toHaveURL(base);
  await expect(page.getByRole('link', { name: 'Progress', exact: true })).toHaveCount(0);
  for (const title of ['Completed work by category', 'Work over time', 'Work by team member']) {
    await expect(page.getByRole('region', { name: title, exact: true })).toBeVisible();
  }
  await page.getByText('View completed work by category data table', { exact: true }).click();
  await expect(
    page.getByRole('table', { name: 'Completed work by category', exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByRole('region', { name: 'Completed this week', exact: true })
      .getByRole('link', { name: /Priya:/ }),
  ).toBeVisible();
});
