import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { sweepExpiredDebugAudio } from '../src/modules/media';

it('expires only debug clips whose deadline has passed, including after restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'meeting-hub-expiry-test-'));
  const expired = 'meeting-hub-debug-audio-fixture-100.m4a';
  const retained = 'meeting-hub-debug-audio-fixture-300.m4a';
  const unrelated = 'fixture-100.m4a';
  try {
    await Promise.all([expired, retained, unrelated].map((name) => writeFile(join(dir, name), '')));
    expect(await sweepExpiredDebugAudio(dir, 200)).toBe(1);
    expect((await readdir(dir)).sort()).toEqual([unrelated, retained].sort());
    expect(await sweepExpiredDebugAudio(dir, 300)).toBe(1);
    expect(await readdir(dir)).toEqual([unrelated]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
