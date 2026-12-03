"""Operator-only deployment tools. Never print configuration, secrets or content."""
import argparse
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shlex
import shutil
import smtplib
import ssl
import stat
import subprocess
import tarfile
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parent
CODE_ROOT = ROOT
ENV = ROOT / '.env.production'
LAST_FAILURE = None


def checksum(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def run(args, *, capture=False, **kwargs):
    global LAST_FAILURE
    output = kwargs.pop('stdout', subprocess.PIPE if capture else subprocess.DEVNULL)
    result = subprocess.run(args, stdout=output, stderr=subprocess.PIPE, **kwargs)
    if result.returncode:
        error = (result.stderr or b'').decode(errors='replace').lower()
        markers = ['permission denied', 'operation not permitted', 'unhealthy', 'not found', 'invalid', 'address already in use', 'port is already allocated', 'no such file', 'denied', 'manifest unknown']
        LAST_FAILURE = {'program': Path(args[0]).name, 'exit': result.returncode,
                        'categories': [marker for marker in markers if marker in error]}
    result.check_returncode()
    return result.stdout


def load():
    if os.name != 'posix' or os.geteuid() != 0:
        raise RuntimeError('Run through sudo on the operator Linux host')
    if ENV.stat().st_mode & 0o077 or ENV.stat().st_uid != 0:
        raise RuntimeError('Production env must be root-owned mode 0600')
    values = {}
    for line in ENV.read_text().splitlines():
        if not line.strip() or line.startswith('#'):
            continue
        key, value = line.split('=', 1)
        pieces = shlex.split(value)
        values[key] = pieces[0] if pieces else ''
    return values


def save(env):
    # Single-quoted dotenv syntax keeps $, spaces and shell metacharacters literal.
    if any("'" in str(v) or '\n' in str(v) for v in env.values()):
        raise RuntimeError('Values cannot contain single quotes or newlines')
    fd = os.open(ENV, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as stream:
        stream.write(''.join(f"{k}='{v}'\n" for k, v in env.items()))


def compose(env, *args, **kwargs):
    return run(['docker', 'compose', '-p', env.get('COMPOSE_PROJECT_NAME', 'meeting-hub-prod'), '--env-file', str(ENV), '-f', str(ROOT / 'docker-compose.prod.yml'), *args],
               env={**os.environ, **env}, **kwargs)


def build_env(domain):
    if not re.fullmatch(r'[a-z0-9.-]+', domain):
        raise RuntimeError('Invalid domain')
    args = argparse.Namespace(domain=domain)
    env = {key: secrets.token_hex(32) for key in (
        'POSTGRES_PASSWORD', 'REDIS_PASSWORD', 'BETTER_AUTH_SECRET', 'LIVEKIT_API_SECRET',
        'GARAGE_RPC_SECRET', 'GARAGE_ADMIN_TOKEN', 'S3_SECRET_ACCESS_KEY')}
    env.update({
        'NODE_ENV': 'production', 'APP_HOST': args.domain, 'ROOM_HOST': 'rooms.' + args.domain,
        'STORAGE_HOST': 'storage.' + args.domain, 'TURN_HOST': 'turn.' + args.domain,
        'WEB_ORIGIN': 'https://' + args.domain, 'BETTER_AUTH_URL': 'https://' + args.domain,
        'PUBLIC_WEB_URL': 'https://' + args.domain, 'LIVEKIT_PUBLIC_URL': 'wss://rooms.' + args.domain,
        'LIVEKIT_URL': 'http://livekit-server:7880', 'ROOM_PROVIDER': 'livekit',
        'LIVEKIT_API_KEY': secrets.token_hex(16), 'S3_ACCESS_KEY_ID': 'GK' + secrets.token_hex(12),
        'S3_REGION': 'garage', 'S3_BUCKET': 'meeting-hub-prod', 'S3_ENDPOINT': 'http://garage:3900',
        'S3_PUBLIC_ENDPOINT': 'https://storage.' + args.domain, 'S3_FORCE_PATH_STYLE': 'true',
        'LIVEKIT_EGRESS_S3_ENDPOINT': 'http://garage:3900',
        'MAX_CONCURRENT_ROOMS': '1', 'MAX_PARTICIPANTS_PER_ROOM': '4', 'HEAVY_JOB_CONCURRENCY': '1',
        'ROOM_MAX_PARTICIPANTS': '4', 'ROOM_MAX_MINUTES': '60', 'WORKER_CONCURRENCY': '1',
        'MEDIA_CONCURRENCY': '1', 'FFMPEG_THREADS': '1', 'MEDIA_TMP_DIR': '/tmp/meeting-hub',
        'WORKSPACE_MONTHLY_MINUTES': '600', 'MAX_UPLOAD_BYTES': '268435456',
        'SIGNUP_MODE': 'invite_only', 'EMAIL_TRANSPORT': 'smtp', 'EMAIL_DAILY_LIMIT': '250',
        'SMTP_HOST': '', 'SMTP_USER': '', 'SMTP_PASSWORD': '', 'SMTP_PORT': '587', 'SMTP_SECURE': 'false',
        'EMAIL_FROM': '', 'TRANSCRIPTION_PROVIDER': 'groq', 'LLM_PROVIDER': 'gemini',
        'GROQ_API_KEY': '', 'GEMINI_API_KEY': '', 'GEMINI_RPM': '1', 'GEMINI_RPD': '20', 'GEMINI_TPM': '32000',
        'TRUST_PROXY_HOPS': '1', 'RATE_LIMIT_ENABLED': 'true', 'RECORDING_TEMP_TTL_HOURS': '48',
        'SERVICE_CPU_CEILING': '2.0', 'WORKER_CPUS': '1.0', 'HTTP_BODY_LIMIT': '1MB',
        'UPLOAD_PART_BODY_LIMIT': '32MB', 'AUTH_REQUESTS_PER_MINUTE': '20', 'SHARE_REQUESTS_PER_MINUTE': '30',
        'IMAGE_PREFIX': 'ghcr.io/OWNER/meeting-hub', 'RELEASE_TAG': 'v0.1.0',
        'PUBLIC_IP': '', 'OPS_ADMIN_USER_IDS': '', 'BACKUP_RECIPIENT': '', 'BACKUP_IDENTITY': '',
        'BACKUP_REMOTE': 'offsite:meeting-hub-backups', 'BACKUP_RETAIN': '7', 'BACKUP_MAX_BYTES': '15000000000',
        'ALERT_TO': '', 'ALERT_FROM': '',
        'FEATURE_FLAGS_OVERRIDE': 'rooms.enabled=true,transcription.per_track_speakers=true',
    })
    env['DATABASE_URL'] = f"postgres://meeting_hub:{env['POSTGRES_PASSWORD']}@postgres:5432/meeting_hub"
    env['REDIS_URL'] = f"redis://:{env['REDIS_PASSWORD']}@redis:6379"
    for key, value in dict(WEB=256, API=512, WORKER=1536, POSTGRES=1536, REDIS=256,
                           GARAGE=384, LIVEKIT=768, EGRESS=2048, CADDY=128).items():
        env[key + '_MEMORY'] = str(value) + 'm'
    return env


def generate(args):
    if os.name != 'posix' or os.geteuid() != 0 or ENV.exists():
        raise RuntimeError('Generate once as root; refusing to replace existing env')
    save(build_env(args.domain))
    print('Root-only env created. Edit required provider, DNS, image and backup settings before starting.')


def configure(env):
    for name in ['POSTGRES_PASSWORD', 'REDIS_PASSWORD', 'BETTER_AUTH_SECRET', 'LIVEKIT_API_SECRET', 'GARAGE_RPC_SECRET', 'GARAGE_ADMIN_TOKEN', 'S3_SECRET_ACCESS_KEY']:
        value = env.get(name, '')
        if len(value) < 32 or len(set(value)) < 12 or re.search('development|meeting.hub|change.?me|example', value, re.I) or hashlib.sha256(value.encode()).hexdigest() in {
            'a8ae6e6ee929abea3afcfc5258c8ccd6f85273e0d4626d26c7279f3250f77c8e',
            '408f3f6c85f213ebd78673f68683cbf385b989f389b18507ced782664be10fd6'}:
            raise RuntimeError('Production secret validation failed')
    for name in ['GROQ_API_KEY', 'GEMINI_API_KEY', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD', 'EMAIL_FROM']:
        if not env.get(name): raise RuntimeError('Required production setting is missing')
    if env.get('EMAIL_TRANSPORT') != 'smtp' or env.get('ROOM_PROVIDER') != 'livekit':
        raise RuntimeError('Production providers must be real')
    generated = ROOT / 'generated'
    generated.mkdir(mode=0o750, exist_ok=True)
    if os.name == 'posix': os.chown(generated, 0, 1000)
    if not re.fullmatch(r'\d{1,3}(\.\d{1,3}){3}', env['PUBLIC_IP']):
        raise RuntimeError('Set PUBLIC_IP to the VM public IPv4 address')
    def write(name, text, group=1000):
        path = generated / name
        path.write_text(text)
        os.chmod(path, 0o640)
        if os.name == 'posix': os.chown(path, 0, group)
    write('redis-password', env['REDIS_PASSWORD'], 999)
    write('redis.conf', f"bind 0.0.0.0\nprotected-mode yes\nappendonly yes\nmaxmemory 192mb\nmaxmemory-policy noeviction\nrequirepass {env['REDIS_PASSWORD']}\n", 999)
    write('garage.toml', 'metadata_dir = "/var/lib/garage/meta"\ndata_dir = "/var/lib/garage/data"\n'
          'db_engine = "sqlite"\nreplication_factor = 1\nrpc_bind_addr = "[::]:3901"\n'
          'rpc_public_addr = "garage:3901"\n' + f'rpc_secret = "{env["GARAGE_RPC_SECRET"]}"\n' +
          '[s3_api]\ns3_region = "garage"\napi_bind_addr = "[::]:3900"\n[admin]\napi_bind_addr = "[::]:3903"\n' +
          f'admin_token = "{env["GARAGE_ADMIN_TOKEN"]}"\n')
    write('livekit.yaml', json.dumps({
        'port': 7880, 'rtc': {'tcp_port': 7881, 'port_range_start': 50000, 'port_range_end': 50100,
                              'node_ip': env['PUBLIC_IP'], 'use_external_ip': False},
        'redis': {'address': 'redis:6379', 'password': env['REDIS_PASSWORD']},
        'keys': {env['LIVEKIT_API_KEY']: env['LIVEKIT_API_SECRET']}, 'room': {'auto_create': False},
        'logging': {'level': 'warn', 'pion_level': 'error', 'json': True},
        'webhook': {'api_key': env['LIVEKIT_API_KEY'], 'urls': ['http://api:4000/v1/rooms/webhook']},
        'turn': {'enabled': True, 'domain': env['TURN_HOST'], 'tls_port': 5349,
                 'external_tls': True, 'udp_port': 3478},
    }))
    write('egress.yaml', json.dumps({'api_key': env['LIVEKIT_API_KEY'], 'api_secret': env['LIVEKIT_API_SECRET'],
          'ws_url': 'ws://livekit-server:7880', 'insecure': True,
          'redis': {'address': 'redis:6379', 'password': env['REDIS_PASSWORD']}, 'health_port': 7979,
          'logging': {'level': 'warn'}}), group=0)
    # Never print interpolated Compose: it contains passwords.
    compose(env, 'config', '--quiet')


def volumes(env):
    for name, uid in [('redis-data', 999), ('garage-data', 1000), ('worker-temp', 1000),
                      ('egress-temp', 1000), ('caddy-data', 1000), ('caddy-config', 1000)]:
        prefix = env.get('COMPOSE_PROJECT_NAME', 'meeting-hub-prod') + '_'
        run(['docker', 'volume', 'create', prefix + name])
        owner = '1001:0' if name == 'egress-temp' else f'{uid}:{uid}'
        run(['docker', 'run', '--rm', '-v', prefix + name + ':/data',
             'alpine:3.23', 'chown', owner, '/data'])


def bootstrap(env):
    compose(env, 'up', '-d', '--wait', 'postgres', 'redis', 'garage')
    run(['docker', 'run', '--rm', '--network', env.get('COMPOSE_PROJECT_NAME', 'meeting-hub-prod') + '_default',
         *[v for key in ['GARAGE_ADMIN_TOKEN', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_BUCKET'] for v in ['-e', key]], '-e', 'GARAGE_ADMIN_URL=http://garage:3903',
         '-e', 'S3_API_URL=http://garage:3900', '-e', 'CORS_ALLOWED_ORIGINS=' + env['WEB_ORIGIN'],
         '-v', str(CODE_ROOT.parent / 'infra/garage/init.sh') + ':/init.sh:ro',
         '--entrypoint', '/bin/sh', 'curlimages/curl:8.22.0', '/init.sh'], env={**os.environ, **env})


def deploy(env, tag):
    if not re.fullmatch(r'v\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?', tag):
        raise RuntimeError('Only version tags are deployable')
    good = ROOT / '.env.production.last-good'
    previous = None
    marker = ROOT / 'generated/release.json'
    if marker.exists(): previous = json.loads(marker.read_text())['tag']
    env['RELEASE_TAG'] = tag
    configure(env)
    try:
        compose(env, 'pull')
        compose(env, 'up', '-d', '--wait', 'postgres', 'redis', 'garage')
        compose(env, 'run', '--rm', 'migrate')
        compose(env, 'up', '-d', '--wait', '--wait-timeout', '180')
        # Public origin and cert are verified; dependencies checked separately in runbook.
        with urllib.request.urlopen(env['WEB_ORIGIN'] + '/health', timeout=10) as response:
            if response.status != 200: raise RuntimeError('Health failed')
        save(env)
        shutil.copyfile(ENV, good)
        os.chmod(good, 0o600)
        marker.write_text(json.dumps({'tag': tag, 'previous': previous}))
        print('Release healthy. Previous release: ' + (previous or 'none (first deployment)'))
    except Exception:
        if previous is None or not good.exists():
            raise RuntimeError('First deployment failed; no previously healthy release exists')
        shutil.copyfile(good, ENV)
        os.chmod(ENV, 0o600)
        restored = load()
        configure(restored)
        compose(restored, 'up', '-d', '--wait', '--wait-timeout', '180')
        raise RuntimeError('Deploy failed; previous image tag restored. Check schema compatibility.')


def backup(env):
    if not env['BACKUP_RECIPIENT']:
        raise RuntimeError('Configure an age recipient; keep the private identity off-server')
    # Share the same advisory capacity lock and slot as application heavy jobs.
    # The database session is held by psql for the complete backup subprocess lifetime.
    lock_sql = "select pg_try_advisory_lock(110011) and not exists(select 1 from room_sessions where ended_at is null);"
    gate = subprocess.Popen(['docker', 'compose', '--env-file', str(ENV), '-f', str(ROOT / 'docker-compose.prod.yml'),
        'exec', '-T', 'postgres', 'psql', '-XAt', '-U', 'meeting_hub', '-d', 'meeting_hub'],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env={**os.environ, **env})
    try:
        gate.stdin.write((lock_sql + '\n').encode()); gate.stdin.flush()
        if gate.stdout.readline().strip() != b't':
            raise RuntimeError('Backup deferred: a room or heavy job is active')
        with tempfile.TemporaryDirectory(prefix='mh-backup-') as temp:
            scratch = Path(temp)
            # Pause writers for consistent DB/PDF snapshot; inbound requests get maintenance errors.
            compose(env, 'stop', 'api', 'worker')
            try:
                with (scratch / 'database.dump').open('wb') as stream:
                    compose(env, 'exec', '-T', 'postgres', 'pg_dump', '-U', 'meeting_hub', '-d', 'meeting_hub', '-Fc', stdout=stream)
                counts = compose(env, 'exec', '-T', 'postgres', 'psql', '-XAt', '-U', 'meeting_hub', '-d', 'meeting_hub', '-c',
                                 "select json_build_object('meetings',(select count(*) from meetings),'document_files',(select count(*) from document_files))", capture=True)
                (scratch / 'smoke.json').write_bytes(counts)
                run(['rclone', 'copy', 'garage:' + env['S3_BUCKET'], str(scratch / 'pdfs'),
                     '--include', '/ws/**/pdf/**', '--config', '/root/.config/rclone/rclone.conf'])
            finally:
                compose(env, 'start', 'api', 'worker')
            files = [p for p in scratch.rglob('*') if p.is_file()]
            manifest = {str(p.relative_to(scratch)): checksum(p) for p in files}
            (scratch / 'manifest.json').write_text(json.dumps(manifest))
            archive = scratch / 'snapshot.tar'
            with tarfile.open(archive, 'w') as tar:
                for name in ['database.dump', 'pdfs', 'manifest.json', 'smoke.json']:
                    if (scratch / name).exists(): tar.add(scratch / name, arcname=name)
            encrypted = scratch / 'snapshot.tar.age'
            run(['age', '-r', env['BACKUP_RECIPIENT'], '-o', str(encrypted), str(archive)])
            stamp = dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
            remote = env['BACKUP_REMOTE'].rstrip('/')
            # Preflight capacity includes existing backups; fail closed instead of overage.
            size = json.loads(run(['rclone', 'size', remote, '--json'], capture=True))['bytes']
            if size + encrypted.stat().st_size > int(env['BACKUP_MAX_BYTES']):
                raise RuntimeError('Off-site free storage budget exhausted')
            dest = remote + '/' + stamp + '.tar.age'
            run(['rclone', 'copyto', str(encrypted), dest])
            verify = scratch / 'verified.age'
            run(['rclone', 'copyto', dest, str(verify)])
            if checksum(verify) != checksum(encrypted):
                raise RuntimeError('Backup verification failed')
            entries = json.loads(run(['rclone', 'lsjson', remote, '--files-only'], capture=True))
            own = sorted(x['Path'] for x in entries if re.fullmatch(r'\d{8}T\d{6}Z\.tar\.age', x['Path']))
            for name in own[:-int(env['BACKUP_RETAIN'])]:
                run(['rclone', 'deletefile', remote + '/' + name])
            marker = ROOT / 'generated/last-backup.json'
            marker.write_text(json.dumps({'completedAt': stamp, 'verified': True}))
            compose(env, 'exec', '-T', 'redis', 'sh', '-c',
                    'REDISCLI_AUTH="$(cat /run/secrets/redis-password)" redis-cli SET meeting-hub:last-backup ' + stamp)
            print('Encrypted off-site backup uploaded and verified.')
    finally:
        gate.stdin.close()
        gate.wait(timeout=10)


def restore(env, archive, identity):
    # Isolated restore only. Never drop or overwrite the production database.
    with tempfile.TemporaryDirectory(prefix='mh-restore-') as temp:
        scratch = Path(temp)
        run(['age', '-d', '-i', identity, '-o', str(scratch / 'snapshot.tar'), archive])
        with tarfile.open(scratch / 'snapshot.tar') as tar:
            tar.extractall(scratch / 'snapshot', filter='data')
        snapshot = scratch / 'snapshot'
        for name, digest in json.loads((snapshot / 'manifest.json').read_text()).items():
            candidate = (snapshot / name).resolve()
            if not candidate.is_relative_to(snapshot.resolve()) or checksum(candidate) != digest:
                raise RuntimeError('Invalid manifest')
        name = 'mh-restore-' + secrets.token_hex(6)
        password = secrets.token_hex(32)
        run(['docker', 'run', '-d', '--name', name, '--network', 'none', '-e', 'POSTGRES_PASSWORD=' + password,
             'pgvector/pgvector:0.8.7-pg18-trixie'])
        try:
            import time
            for _ in range(60):
                if subprocess.run(['docker', 'exec', name, 'pg_isready', '-U', 'postgres'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0: break
                time.sleep(1)
            with (snapshot / 'database.dump').open('rb') as stream:
                run(['docker', 'exec', '-i', name, 'pg_restore', '-U', 'postgres', '-d', 'postgres', '--no-owner', '--exit-on-error'], stdin=stream)
            result = run(['docker', 'exec', name, 'psql', '-XAt', '-U', 'postgres', '-c',
                          "select case when to_regclass('public.meetings') is not null and to_regclass('public.document_files') is not null then 1 else 0 end"], capture=True)
            if result.strip() != b'1': raise RuntimeError('Restore smoke query failed')
            if (snapshot / 'smoke.json').exists():
                counts = run(['docker', 'exec', name, 'psql', '-XAt', '-U', 'postgres', '-c',
                    "select json_build_object('meetings',(select count(*) from meetings),'document_files',(select count(*) from document_files))"], capture=True)
                if json.loads(counts) != json.loads((snapshot / 'smoke.json').read_text()):
                    raise RuntimeError('Restored row counts differ from snapshot')
            print('Fresh-container restore and schema smoke query passed. PDFs verified against manifest.')
        finally:
            run(['docker', 'rm', '-fv', name])


def monitor(env):
    import time
    reasons = []
    disk = shutil.disk_usage(ROOT)
    if disk.free / disk.total < .15: reasons.append('disk space low')
    mem = dict(line.split(':', 1) for line in Path('/proc/meminfo').read_text().splitlines())
    if int(mem['MemAvailable'].split()[0]) < 512 * 1024: reasons.append('available memory low')
    marker = ROOT / 'generated/last-backup.json'
    if not marker.exists() or time.time() - marker.stat().st_mtime > 30 * 3600: reasons.append('backup older than 30 hours')
    ids = compose(env, 'ps', '-a', '-q', capture=True).decode().split()
    seen = set()
    for container in ids:
        state = run(['docker', 'inspect', '--format', '{{.RestartCount}} {{.State.Status}} {{index .Config.Labels "com.docker.compose.service"}}', container], capture=True).decode().split()
        if state[2] == 'migrate': continue
        seen.add(state[2])
        if int(state[0]) > 3 or state[1] != 'running': reasons.append('container restart/state threshold exceeded')
    if not {'web', 'api', 'worker', 'postgres', 'redis', 'garage', 'livekit-server', 'livekit-egress', 'caddy'}.issubset(seen):
        reasons.append('required container missing')
    depth = compose(env, 'exec', '-T', 'redis', 'sh', '-c',
        'export REDISCLI_AUTH="$(cat /run/secrets/redis-password)"; redis-cli LLEN "${QUEUE_PREFIX:-bull}:media:wait"', capture=True)
    if int(depth) > 20: reasons.append('media queue depth exceeds 20')
    payload = {'checkedAt': dt.datetime.now(dt.timezone.utc).isoformat(), 'alerts': sorted(set(reasons)),
               'diskFreeBytes': disk.free, 'queueDepth': int(depth)}
    (ROOT / 'generated/status.json').write_text(json.dumps(payload))
    if reasons and env.get('ALERT_TO'):
        last_alert = ROOT / 'generated/last-alert'
        if last_alert.exists() and time.time() - last_alert.stat().st_mtime < 3600:
            print('Operations checks completed; alert throttled.')
            return
        from email.message import EmailMessage
        message = EmailMessage()
        message['From'], message['To'], message['Subject'] = env['ALERT_FROM'], env['ALERT_TO'], 'Meeting Hub operations alert'
        message.set_content('\n'.join(sorted(set(reasons))))
        secure = env.get('SMTP_SECURE', 'false') in ('true', '1')
        transport = smtplib.SMTP_SSL if secure else smtplib.SMTP
        with transport(env['SMTP_HOST'], int(env['SMTP_PORT']), timeout=15, **({'context': ssl.create_default_context()} if secure else {})) as smtp:
            if not secure: smtp.starttls(context=ssl.create_default_context())
            smtp.login(env['SMTP_USER'], env.get('SMTP_PASSWORD') or env['SMTP_PASS']); smtp.send_message(message)
        last_alert.touch()
    print('Operations checks completed; alerts: ' + str(len(reasons)))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['generate', 'configure', 'init-volumes', 'bootstrap', 'deploy', 'backup', 'restore', 'monitor'])
    parser.add_argument('--domain'); parser.add_argument('--tag'); parser.add_argument('--archive'); parser.add_argument('--identity')
    args = parser.parse_args()
    try:
        if args.action == 'generate': generate(args)
        else:
            env = load()
            if args.action == 'configure': configure(env)
            elif args.action == 'init-volumes': volumes(env)
            elif args.action == 'bootstrap': bootstrap(env)
            elif args.action == 'deploy': deploy(env, args.tag)
            elif args.action == 'backup': backup(env)
            elif args.action == 'restore': restore(env, args.archive, args.identity)
            elif args.action == 'monitor': monitor(env)
    except Exception:
        print('Operation failed. No secret or content diagnostics emitted; use the runbook checks.')
        raise SystemExit(1)
