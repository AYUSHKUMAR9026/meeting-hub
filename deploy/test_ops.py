"""Offline operator-script invariants. No Docker, network, provider or cloud calls."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import ops


class DeploymentTests(unittest.TestCase):
    def test_failed_release_restores_last_healthy_tag_without_reversing_schema(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / 'generated').mkdir()
            (root / 'generated/release.json').write_text(json.dumps({'tag': 'v1.0.0'}))
            original = {'RELEASE_TAG': 'v1.0.0', 'WEB_ORIGIN': 'https://app.example.test'}
            calls = []
            with patch.object(ops, 'ROOT', root), patch.object(ops, 'ENV', root / '.env.production'):
                ops.save(original)
                (root / '.env.production.last-good').write_bytes(ops.ENV.read_bytes())
                def compose(env, *args, **kwargs):
                    calls.append((env['RELEASE_TAG'], args))
                    if args[:3] == ('run', '--rm', 'migrate'):
                        raise RuntimeError('synthetic migration failure')
                with patch.object(ops, 'compose', compose), patch.object(ops, 'configure'), patch.object(ops, 'load', return_value=original):
                    with self.assertRaisesRegex(RuntimeError, 'previous image tag restored'):
                        ops.deploy(dict(original), 'v1.1.0')
                self.assertIn(('v1.0.0', ('up', '-d', '--wait', '--wait-timeout', '180')), calls)
                self.assertEqual(json.loads((root / 'generated/release.json').read_text())['tag'], 'v1.0.0')
                self.assertFalse(any('down' in args for _, args in calls))

    def test_invalid_tag_is_rejected_before_running_any_command(self):
        with patch.object(ops, 'compose') as compose:
            with self.assertRaises(RuntimeError):
                ops.deploy({}, '../untrusted')
            compose.assert_not_called()

    def test_generated_defaults_and_nonreplacement_guard(self):
        env = ops.build_env('example.test')
        self.assertEqual([env[x] for x in ['MAX_CONCURRENT_ROOMS', 'MAX_PARTICIPANTS_PER_ROOM', 'HEAVY_JOB_CONCURRENCY']], ['1', '4', '1'])
        self.assertEqual(env['SIGNUP_MODE'], 'invite_only')
        self.assertEqual(sum(int(env[x + '_MEMORY'][:-1]) for x in ['WEB', 'API', 'WORKER', 'POSTGRES', 'REDIS', 'GARAGE', 'LIVEKIT', 'EGRESS', 'CADDY']), 7424)
        self.assertNotEqual(env['POSTGRES_PASSWORD'], env['REDIS_PASSWORD'])
        self.assertEqual(env['GROQ_API_KEY'], '')


if __name__ == '__main__':
    unittest.main()
