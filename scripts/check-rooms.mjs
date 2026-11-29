import { spawnSync } from 'node:child_process';

// Run from the actual LiveKit container: host-side readiness cannot detect a
// broken callback route. An unsigned request must reach the signature validator.
const result = spawnSync(
  'docker',
  [
    'compose',
    '-f',
    'infra/docker-compose.yml',
    'exec',
    '-T',
    'livekit-server',
    'wget',
    '-S',
    '-O',
    '-',
    '-T',
    '5',
    '--header=Content-Type: application/webhook+json',
    '--post-data={}',
    'http://host.docker.internal:4000/v1/rooms/webhook',
  ],
  { encoding: 'utf8', timeout: 15000, windowsHide: true },
);
if (!result.error && /HTTP\/1\.1 401\b/.test(result.stderr ?? '')) {
  process.stdout.write('LiveKit can reach the API webhook; unsigned events are rejected (401).\n');
} else {
  process.stderr.write(
    'Automatic recording is unavailable: LiveKit cannot reach the API webhook signature validator.\n' +
      'Start the API on 0.0.0.0:4000 and check Docker-to-host routing. On Docker Desktop, remove\n' +
      'LIVEKIT_HOST_GATEWAY from .env.local and recreate livekit-server with the base Compose file.\n' +
      (result.error
        ? result.error.message
        : result.stderr || result.stdout || 'Docker exec failed') +
      '\n',
  );
  process.exitCode = 1;
}
