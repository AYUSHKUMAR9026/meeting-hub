"""Linux/native ARM64 synthetic benchmark. Output contains numeric metrics only."""
import json
import math
import os
from pathlib import Path
import platform
import re
import secrets
import shutil
import statistics
import subprocess
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[2]
RESULTS = ROOT / 'deploy/spikes/results'
PROJECT = 'mh-capacity-spike'


def command(args, capture=False):
    return subprocess.run(args, check=True, text=True,
                          stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL).stdout


def main():
    if platform.system() != 'Linux' or platform.machine() not in ('aarch64', 'arm64'):
        raise RuntimeError('Requires native Linux ARM64; emulated results are not accepted by this runner')
    if (os.cpu_count() or 0) < 2:
        raise RuntimeError('Needs at least two host CPUs')
    generator_cpus = '2,3' if (os.cpu_count() or 0) >= 4 else '0,1'
    arch = command(['docker', 'info', '--format', '{{.Architecture}}'], True).strip()
    if arch not in ('aarch64', 'arm64'):
        raise RuntimeError('Docker daemon is not native ARM64')
    RESULTS.mkdir(exist_ok=True)
    if any(RESULTS.iterdir()):
        raise RuntimeError('Use a fresh results directory to avoid stale artifacts')
    # Separate load-generator resources from the two-core aggregate service slice.
    command(['sudo', 'systemctl', 'set-property', '--runtime', 'mh-capacity.slice',
             'CPUQuota=200%', 'MemoryMax=10G', 'MemorySwapMax=0'])
    command(['docker', 'build', '--platform', 'linux/arm64', '-f',
             'deploy/spikes/Dockerfile', '-t', 'mh-capacity-tools', '.'])
    with tempfile.TemporaryDirectory(prefix='mh-capacity-') as temp:
        private = Path(temp)
        os.chmod(private, 0o700)
        data = private / 'data'
        data.mkdir(mode=0o777)
        os.chmod(data, 0o777)  # Disposable synthetic files, supports upstream Egress UID.
        key, secret = secrets.token_hex(16), secrets.token_hex(32)
        (data / 'credentials.json').write_text(json.dumps({'key': key, 'secret': secret}))
        (private / 'livekit.yaml').write_text(json.dumps({
            'port': 7880, 'bind_addresses': ['127.0.0.1'],
            'rtc': {'tcp_port': 7881, 'udp_port': 7882, 'use_external_ip': False,
                    'enable_loopback_candidate': True},
            'redis': {'address': '127.0.0.1:6379'}, 'keys': {key: secret}}))
        (private / 'egress.yaml').write_text(json.dumps({
            'api_key': key, 'api_secret': secret, 'ws_url': 'ws://127.0.0.1:7880',
            'insecure': True, 'redis': {'address': '127.0.0.1:6379'}, 'health_port': 7979}))
        (private / 'garage.toml').write_text(
            'metadata_dir = "/tmp/meta"\ndata_dir = "/tmp/data"\ndb_engine = "sqlite"\n'
            'replication_factor = 1\nrpc_bind_addr = "127.0.0.1:3901"\n'
            'rpc_public_addr = "127.0.0.1:3901"\nrpc_secret = "' + secrets.token_hex(32) +
            '"\n[s3_api]\ns3_region = "garage"\napi_bind_addr = "127.0.0.1:3900"\n')
        def service(image, memory, **extra):
            return {'image': image, 'platform': 'linux/arm64', 'network_mode': 'host',
                    'cgroup_parent': 'mh-capacity.slice', 'cpuset': '0,1',
                    'mem_limit': memory, 'logging': {'driver': 'none'}, **extra}
        services = {
            'redis': service('redis:8.8.3-alpine', '256m', command=[
                'redis-server', '--bind', '127.0.0.1', '--appendonly', 'yes', '--maxmemory-policy', 'noeviction']),
            'postgres': service('pgvector/pgvector:0.8.7-pg18-trixie', '1536m',
                                environment={'POSTGRES_PASSWORD': secrets.token_hex(32)},
                                command=['postgres', '-c', 'listen_addresses=127.0.0.1']),
            'garage': service('dxflrs/garage:v2.4.1', '384m', volumes=[f'{private}/garage.toml:/etc/garage.toml:ro']),
            'caddy': service('caddy:2.11.7', '128m', command=[
                'caddy', 'respond', '--listen', '127.0.0.1:8080', '--body', 'synthetic']),
            'livekit': service('livekit/livekit-server:v1.9.11', '768m',
                               command=['--config', '/etc/livekit.yaml'],
                               volumes=[f'{private}/livekit.yaml:/etc/livekit.yaml:ro']),
            'egress': service('livekit/egress:v1.15.0', '2048m',
                              environment={'EGRESS_CONFIG_FILE': '/etc/egress.yaml'},
                              volumes=[f'{private}/egress.yaml:/etc/egress.yaml:ro', f'{data}:/recordings']),
        }
        compose = private / 'compose.json'
        compose.write_text(json.dumps({'services': services}))
        dc = ['docker', 'compose', '-p', PROJECT, '-f', str(compose)]
        samples, stopped = [], threading.Event()

        def sample():
            while not stopped.is_set():
                try:
                    phase = (data / 'phase').read_text().strip()
                    text = command(['docker', 'stats', '--no-stream', '--format', '{{json .}}',
                                    *[f'{PROJECT}-{name}-1' for name in services]], True)
                    for line in text.splitlines():
                        row = json.loads(line)
                        samples.append({'phase': phase, 'time': time.time(),
                                        'service': row['Name'].removeprefix(PROJECT + '-').removesuffix('-1'),
                                        'cpu_percent': float(row['CPUPerc'].rstrip('%')),
                                        'memory': row['MemUsage'].split(' / ')[0]})
                except Exception:
                    samples.append({'phase': 'sample-error'})
                stopped.wait(3)

        def workload(*args, heavy=False):
            return command(['docker', 'run', '--rm', '--platform', 'linux/arm64',
                            '--network', 'host', '--log-driver', 'none',
                            '--cpuset-cpus', '0,1' if heavy else generator_cpus,
                            *(['--cgroup-parent', 'mh-capacity.slice', '--memory', '1536m',
                               '--memory-swap', '1536m'] if heavy else []),
                            '-v', f'{data}:/results', 'mh-capacity-tools', *args])

        # Safe provenance only; never inspect image/container environment or full configs.
        (RESULTS / 'environment.json').write_text(json.dumps({
            'architecture': platform.machine(), 'host_cpus': os.cpu_count(),
            'kernel': platform.release(), 'execution': 'native-arm64-no-qemu',
            'service_cpu_quota': 2, 'service_memory_cap_gib': 10,
            'generator_shares_service_cpus': generator_cpus == '0,1',
            'ffmpeg_version': command(['docker', 'run', '--rm', '--entrypoint', 'ffmpeg',
                                       'mh-capacity-tools', '-version'], True).splitlines()[0],
        }, indent=2))
        sampler = None
        try:
            command(dc + ['up', '-d', 'redis', 'postgres', 'garage', 'caddy', 'livekit'])
            time.sleep(15)
            command(dc + ['up', '-d', 'egress'])
            (RESULTS / 'images.json').write_text(json.dumps({
                name: command(['docker', 'image', 'inspect', '--format', '{{.Id}}',
                               config['image']], True).strip()
                for name, config in services.items()}, indent=2))
            time.sleep(30)
            (data / 'phase').write_text('idle')
            sampler = threading.Thread(target=sample, daemon=True)
            sampler.start()
            time.sleep(60)
            for n in (1, 2, 4, 6):
                (data / 'phase').write_text('warmup')
                workload('call', str(n), '120')
                # Verify output independently of SDK status; never copy audio to artifacts.
                for i in range(n):
                    if (data / f'{n}-{i}.ogg').stat().st_size < 1024:
                        raise RuntimeError('Missing audio output')
                time.sleep(15)
            (data / 'phase').write_text('ffmpeg')
            workload('ffmpeg', heavy=True)
            shutil.copyfile(data / 'ffmpeg.json', RESULTS / 'ffmpeg.json')
            # Inspect only numeric state fields; never export config, env, logs or tokens.
            states = []
            for name in services:
                states.append({'service': name, 'state': command([
                    'docker', 'inspect', '--format',
                    '{{.State.Running}} {{.State.OOMKilled}} {{.RestartCount}}', f'{PROJECT}-{name}-1'], True).strip()})
            (RESULTS / 'state.json').write_text(json.dumps(states, indent=2))
            if any(x['state'] != 'true false 0' for x in states):
                raise RuntimeError('Container stopped, restarted or OOM killed')
        finally:
            stopped.set()
            if sampler:
                sampler.join(timeout=15)
            (RESULTS / 'samples.json').write_text(json.dumps(samples, indent=2))
            command(dc + ['down', '-v', '--remove-orphans'])
        if any(x['phase'] == 'sample-error' for x in samples):
            raise RuntimeError('Incomplete sampling')
        summary = []
        for phase in ('idle', 'tracks-1', 'tracks-2', 'tracks-4', 'tracks-6'):
            for name in services:
                rows = [r for r in samples if r['phase'] == phase and r['service'] == name]
                if len(rows) < 10:
                    raise RuntimeError('Insufficient samples')
                values = sorted(r['cpu_percent'] for r in rows)
                def mib(value):
                    number, unit = re.fullmatch(r'([\d.]+)\s*(B|KiB|MiB|GiB)', value).groups()
                    return float(number) * {'B': 1 / 1048576, 'KiB': 1 / 1024, 'MiB': 1, 'GiB': 1024}[unit]
                summary.append({'phase': phase, 'service': name, 'samples': len(rows),
                                'cpu_mean_percent': statistics.mean(values),
                                'cpu_p95_percent': values[math.ceil(len(values) * .95) - 1],
                                'memory_max_mib': max(mib(r['memory']) for r in rows)})
        (RESULTS / 'summary.json').write_text(json.dumps(summary, indent=2))
        print('Native ARM64 spike complete; numeric artifacts in deploy/spikes/results.')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('Capacity spike failed. No secrets, SDK diagnostics or content emitted.')
        raise SystemExit(1)
