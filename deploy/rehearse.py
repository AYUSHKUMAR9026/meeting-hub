"""Disposable local production-mode rehearsal. Synthetic secrets/data; no cloud calls."""
import datetime as dt
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
import ops


def main(build=True):
    repo = ops.CODE_ROOT.parent
    if build:
        for name, dockerfile in [('server', 'infra/docker/server.Dockerfile'), ('web', 'infra/docker/web.Dockerfile'), ('caddy', 'deploy/caddy.Dockerfile')]:
            print('Building rehearsal ' + name + ' image...', flush=True)
            ops.run(['docker', 'build', '-f', str(repo / dockerfile), '--build-arg', 'API_INTERNAL_URL=http://api:4000',
                     '-t', f'meeting-hub-rehearsal/{name}:v0.0.0', str(repo)])
    with tempfile.TemporaryDirectory(prefix='mh-rehearsal-') as temp:
        ops.ROOT = Path(temp)
        ops.ENV = ops.ROOT / '.env.production'
        shutil.copyfile(repo / 'deploy/docker-compose.prod.yml', ops.ROOT / 'docker-compose.prod.yml')
        shutil.copyfile(repo / 'deploy/Caddyfile', ops.ROOT / 'Caddyfile')
        env = ops.build_env('app.test')
        origin = 'https://app.test:18443'
        env.update({'WEB_ORIGIN': origin, 'BETTER_AUTH_URL': origin, 'PUBLIC_WEB_URL': origin,
                    'S3_PUBLIC_ENDPOINT': 'https://storage.app.test:18443', 'LIVEKIT_PUBLIC_URL': 'wss://rooms.app.test:18443'})
        env.update({'IMAGE_PREFIX': 'meeting-hub-rehearsal', 'RELEASE_TAG': 'v0.0.0',
                    'COMPOSE_PROJECT_NAME': 'meeting-hub-rehearsal-' + secrets.token_hex(4),
                    'PUBLIC_IP': '127.0.0.1', 'TLS_DIRECTIVE': 'tls internal', 'SIGNUP_MODE': 'open',
                    'SMTP_HOST': 'smtp.fixture', 'SMTP_PORT': '1025', 'SMTP_USER': 'synthetic',
                    'SMTP_PASSWORD': secrets.token_hex(32), 'EMAIL_FROM': 'fixture@example.test',
                    'GROQ_API_KEY': secrets.token_hex(32), 'GEMINI_API_KEY': secrets.token_hex(32),
                    'FEATURE_FLAGS_OVERRIDE': 'rooms.enabled=true,transcription.per_track_speakers=true,meetings.upload=true,workspaces.invitations=true'})
        ops.save(env)
        print('Validating isolated production configuration...', flush=True)
        ops.configure(env)
        # Generate a synthetic SMTP TLS certificate, and trust only that CA in the API.
        tls = ops.ROOT / 'generated'
        ops.run(['docker', 'run', '--rm', '-v', str(tls) + ':/tls', 'alpine:3.23', 'sh', '-c',
                 'apk add --no-cache openssl >/dev/null && openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=smtp.fixture -addext subjectAltName=DNS:smtp.fixture -keyout /tls/smtp.key -out /tls/smtp.crt && chmod 644 /tls/smtp.key /tls/smtp.crt'])
        model = json.loads(ops.compose(env, '--profile', 'tools', 'config', '--format', 'json', capture=True))
        for name, service in model['services'].items():
            if name == 'livekit-server': service['ports'] = []
            for port in service.get('ports', []):
                port['host_ip'] = '127.0.0.1'
                port['published'] = {80: '18080', 443: '18443', 5349: '15349'}[int(port['published'])]
        model['services']['api']['environment']['NODE_EXTRA_CA_CERTS'] = '/tls/smtp.crt'
        model['services']['api']['volumes'].append({'type': 'bind', 'source': str(tls / 'smtp.crt'), 'target': '/tls/smtp.crt', 'read_only': True})
        model['services']['smtp-fixture'] = {
            'image': 'axllent/mailpit:v1.31.4', 'environment': {'MP_SMTP_AUTH_ACCEPT_ANY': 'true',
                'MP_SMTP_AUTH_ALLOW_INSECURE': 'false', 'MP_SMTP_TLS_CERT': '/tls/smtp.crt', 'MP_SMTP_TLS_KEY': '/tls/smtp.key'},
            'networks': {'default': {'aliases': ['smtp.fixture']}},
            'volumes': [{'type': 'bind', 'source': str(tls), 'target': '/tls', 'read_only': True}],
            'logging': {'driver': 'none'},
        }
        # JSON is valid YAML. Keep resolved secrets only in this private temporary directory.
        (ops.ROOT / 'docker-compose.prod.yml').write_text(json.dumps(model))
        cookie = ops.ROOT / 'cookies.txt'
        ca = ops.ROOT / 'caddy-root.crt'
        def request(path, method='GET', data=None, expected=200):
            args = ['curl', '--silent', '--show-error', '--noproxy', '*', '--cacert', str(ca),
                    *(['--ssl-no-revoke'] if os.name == 'nt' else []), '--resolve', 'app.test:18443:127.0.0.1',
                    '-b', str(cookie), '-c', str(cookie), '-H', 'Origin: ' + origin, '-X', method,
                    '-w', '\n%{http_code}', origin + path]
            if data is not None: args += ['-H', 'Content-Type: application/json', '--data-binary', json.dumps(data)]
            raw = ops.run(args, capture=True).decode()
            body, status = raw.rsplit('\n', 1)
            if int(status) != expected:
                print('HTTPS smoke status mismatch: ' + path.split('?')[0] + '; expected=' + str(expected) + '; actual=' + status, flush=True)
                raise RuntimeError('HTTP smoke check failed')
            return json.loads(body) if body else None
        try:
            print('Initializing isolated infrastructure...', flush=True)
            ops.volumes(env)
            ops.bootstrap(env)
            print('Running migrations...', flush=True)
            ops.compose(env, 'run', '--rm', 'migrate')
            print('Waiting for production services...', flush=True)
            ops.compose(env, 'up', '-d', '--wait', '--wait-timeout', '180')
            cid = ops.compose(env, 'ps', '-q', 'caddy', capture=True).decode().strip()
            ops.run(['docker', 'cp', cid + ':/data/caddy/pki/authorities/local/root.crt', str(ca)])
            print('Checking HTTPS and account flow...', flush=True)
            request('/health')
            request('/ready', expected=401)
            request('/openapi.json', expected=404)
            request('/v1/system/flags', expected=404)
            password = secrets.token_hex(20)
            request('/api/auth/sign-up/email', 'POST', {'email': 'fixture@example.test', 'name': 'Synthetic', 'password': password})
            # Bypass clicking the synthetic inbox link; no verification tokens or email bodies are exported.
            ops.compose(env, 'exec', '-T', 'postgres', 'psql', '-U', 'meeting_hub', '-d', 'meeting_hub', '-c',
                        'update "user" set email_verified=true where email=\'fixture@example.test\'')
            request('/api/auth/sign-in/email', 'POST', {'email': 'fixture@example.test', 'password': password})
            request('/ready')
            workspace = request('/v1/workspaces', 'POST', {'name': 'Synthetic rehearsal'}, 201)
            request('/v1/workspaces/' + workspace['id'] + '/meetings', 'POST',
                    {'title': 'Synthetic rehearsal', 'occurredAt': dt.datetime.now(dt.timezone.utc).isoformat(), 'participantIds': []}, 201)
            print('Production-mode HTTPS signup/signin/meeting/health smoke passed. AI remained disabled.')
        except Exception:
            print('Sanitized failure classification: ' + json.dumps(ops.LAST_FAILURE), flush=True)
            for service in ['postgres', 'redis', 'garage', 'api', 'worker', 'livekit-server', 'livekit-egress', 'caddy', 'web']:
                try:
                    cid = ops.compose(env, 'ps', '-a', '-q', service, capture=True).decode().strip()
                    if not cid: continue
                    state = ops.run(['docker', 'inspect', '--format', '{{.State.Status}} {{.State.ExitCode}} {{if .State.Health}}{{.State.Health.Status}}{{end}}', cid], capture=True).decode().strip()
                    logs = subprocess.run(['docker', 'logs', '--tail', '50', cid], stdout=subprocess.PIPE, stderr=subprocess.STDOUT).stdout.decode(errors='replace').lower()
                    markers = [m for m in ['permission denied', 'operation not permitted', 'invalid', 'no such file', 'unrecognized', 'unsupported', 'authentication failed', 'error'] if m in logs]
                    print(json.dumps({'service': service, 'state': state, 'markers': markers}), flush=True)
                except Exception: pass
            raise
        finally:
            ops.compose(env, 'down', '-v', '--remove-orphans')


if __name__ == '__main__':
    import sys
    try: main('--skip-build' not in sys.argv)
    except Exception as error:
        print('Failure type: ' + type(error).__name__ + '; classification: ' + json.dumps(ops.LAST_FAILURE))
        print('Rehearsal failed. No config, secrets, credentials or response content emitted.')
        raise SystemExit(1)
