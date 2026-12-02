import { pdfText } from './pdf';
import { test, expect, type Page } from '@playwright/test';
import { linkFromEmail } from './mailpit';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const liveAi = process.env.E2E_LIVE_AI === '1';
const bundledSpeech = fileURLToPath(new URL('./fixtures/royalty-free-speech.wav', import.meta.url));
const audioFile = process.env.E2E_AUDIO_FILE ?? bundledSpeech;
if (liveAi && (process.env.E2E_REUSE_FULL !== '1' || !audioFile || !existsSync(audioFile))) {
  throw new Error(
    'Real AI room testing requires E2E_REUSE_FULL=1 and E2E_AUDIO_FILE=<speech.wav>.',
  );
}

test.use({
  permissions: ['camera', 'microphone'],
  launchOptions: {
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${audioFile}`,
    ],
  },
});
test.skip(process.env.E2E_ROOMS !== '1', 'Optional self-hosted LiveKit test');
async function register(page: Page, name: string, email: string) {
  await page.goto('/sign-up');
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('room-test-password');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('We sent a verification link', { exact: false })).toBeVisible();
  await page.goto(await linkFromEmail(email, 'Verify your email'));
  await page.getByRole('link', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/onboarding/);
}
test('member invitation and two-browser live meeting save a dated PDF without audio', async ({
  browser,
}) => {
  test.setTimeout(liveAi ? 900000 : 300000);
  const stamp = Date.now().toString(36);
  const hostContext = await browser.newContext({ permissions: ['camera', 'microphone'] });
  const guestContext = await browser.newContext({ permissions: ['camera', 'microphone'] });
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();
  let meetingId: string | undefined;
  try {
    const email = `room-guest-${stamp}@e2e.test`;
    await register(host, 'Room Host', `room-host-${stamp}@e2e.test`);
    const headers = { origin: 'http://localhost:3000' };
    const created = await host.request.post('/v1/workspaces', {
      headers,
      data: { name: 'Room ' + stamp, timezone: 'Asia/Kolkata' },
    });
    expect(created.ok()).toBeTruthy();
    const workspace = (await created.json()) as { id: string; slug: string };
    if (liveAi) {
      const consent = await host.request.patch(`/v1/workspaces/${workspace.id}`, {
        headers,
        data: { settings: { externalAiEnabled: true } },
      });
      expect(consent.ok()).toBeTruthy();
    }
    await host.goto(`/w/${workspace.slug}/meetings/new`);
    await host.getByRole('button', { name: 'Schedule a meeting', exact: true }).click();
    await host.getByLabel('Title', { exact: true }).fill('Live room ' + stamp);
    await host.getByLabel('Date and time', { exact: true }).fill('2026-11-26T15:00');
    await host.getByLabel('Invite someone by email').fill(email);
    await host.getByRole('checkbox', { name: /agreed to be recorded/ }).check();
    await host.getByRole('button', { name: 'Schedule meeting', exact: true }).click();
    await expect(host).toHaveURL(/\/m\/[0-9a-f-]{36}$/);
    const path = new URL(host.url()).pathname;
    meetingId = path.split('/').at(-1)!;
    process.stdout.write(
      `Recording smoke meeting: ${meetingId} (${liveAi ? 'configured AI' : 'fake AI'})\n`,
    );
    const invitation = await linkFromEmail(email, 'invited you');
    await register(guest, 'Room Guest', email);
    await guest.goto(invitation);
    await expect(guest.getByText('Live room ' + stamp, { exact: true })).toBeVisible();
    await guest.getByRole('button', { name: 'Join Room ' + stamp, exact: true }).click();
    await host.getByRole('button', { name: 'Start meeting', exact: true }).click();
    await host.getByRole('link', { name: 'Join meeting', exact: true }).click();
    await guest.goto(path + '/room');
    for (const page of [host, guest]) {
      await page.getByRole('checkbox', { name: 'I acknowledge' }).check();
      await page.getByRole('button', { name: 'Join Room', exact: true }).click();
      await expect(page.getByTestId('room-fullscreen-container')).toBeVisible();
    }
    await expect(host.getByTestId('participant-tile')).toHaveCount(2);
    await host.getByRole('button', { name: 'Expand Room Host to full screen' }).click();
    await expect(host.getByTestId('room-fullscreen-container')).toHaveAttribute(
      'data-fullscreen',
      'true',
    );
    const viewport = host.viewportSize()!;
    await expect
      .poll(async () => {
        const box = await host.getByTestId('room-fullscreen-container').boundingBox();
        return Boolean(
          box &&
          Math.abs(box.width - viewport.width) < 2 &&
          Math.abs(box.height - viewport.height) < 2,
        );
      })
      .toBe(true);
    await host.keyboard.press('Escape');
    await expect(host.getByTestId('room-fullscreen-container')).toHaveAttribute(
      'data-fullscreen',
      'false',
    );
    await expect
      .poll(
        async () => {
          const response = await host.request.get(`/v1/meetings/${meetingId}/room`);
          const view = (await response.json()) as {
            audioDiagnostics?: {
              browser?: Record<string, { micPublished?: boolean; peakLevel?: number }>;
            };
          };
          return Object.values(view.audioDiagnostics?.browser ?? {}).some(
            (mic) => mic.micPublished && (mic.peakLevel ?? 0) > 0.002,
          );
        },
        { timeout: 30000 },
      )
      .toBe(true);
    // Published microphones alone do not prove recording started: lost webhooks
    // previously left this meeting with no Egress exports at all.
    await expect
      .poll(
        async () => {
          const response = await host.request.get(`/v1/meetings/${meetingId}/room`);
          expect(response.ok()).toBeTruthy();
          return ((await response.json()) as { recordingStatus: string }).recordingStatus;
        },
        { timeout: 60000 },
      )
      .toBe('active');
    await expect
      .poll(
        () =>
          host
            .locator('audio')
            .evaluateAll(
              (elements, seconds) =>
                elements.some((el) => el instanceof HTMLMediaElement && el.currentTime > seconds),
              liveAi ? 30 : 5,
            ),
        { timeout: 60000 },
      )
      .toBe(true);
    await host.getByRole('button', { name: 'End for everyone' }).click();
    await expect(host).toHaveURL(path, { timeout: 60000 });
    await expect(guest).toHaveURL(path, { timeout: 60000 });
    const mediaRequests: string[] = [];
    host.on('request', (request) => {
      if (/\/v1\/meetings\/[^/]+\/(media|recording)(?:\?|$)/.test(request.url()))
        mediaRequests.push(request.url());
    });
    await expect(host.getByTestId('meeting-status')).toHaveText('Ready', {
      timeout: liveAi ? 600000 : 180000,
    });
    await expect
      .poll(async () => {
        const response = await host.request.get(`/v1/meetings/${meetingId}/room`);
        const view = (await response.json()) as {
          audioDiagnostics?: {
            processing?: { step: string; metrics?: { inputAudio?: { isSilent?: boolean } } }[];
          };
        };
        return Boolean(
          view.audioDiagnostics?.processing?.some(
            (step) => step.step === 'prepare_media' && step.metrics?.inputAudio?.isSilent === false,
          ),
        );
      })
      .toBe(true);
    await expect(host.getByTestId('decision-pdf')).toBeVisible();
    const response = await host.request.get(
      new URL(
        (await host.getByTestId('decision-pdf').getAttribute('src')) ?? '',
        host.url(),
      ).toString(),
    );
    expect(response.ok()).toBeTruthy();
    const text = await pdfText(await response.body());
    if (liveAi) {
      expect(text).toMatch(/decision|action/i);
      expect(text.length).toBeGreaterThan(100);
    } else {
      expect(text).toContain('Review the agenda');
    }
    await expect(host.getByTestId('meeting-audio')).toHaveCount(0);
    expect(mediaRequests).toEqual([]);
    await host.goto(`/w/${workspace.slug}/meetings`);
    await expect(
      host.locator('time').filter({ hasText: /Nov.*26.*2026|26.*Nov.*2026/ }),
    ).toBeVisible();
    await expect(host.getByRole('link', { name: 'View PDF', exact: true })).toBeVisible();
  } finally {
    if (meetingId)
      await host.request
        .post(`/v1/meetings/${meetingId}/room/end`, {
          headers: { origin: 'http://localhost:3000' },
        })
        .catch(() => {});
    await hostContext.close().catch(() => {});
    await guestContext.close().catch(() => {});
  }
});
