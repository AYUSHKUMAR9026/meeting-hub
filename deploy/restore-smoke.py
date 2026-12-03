"""Synthetic dump -> encrypted archive -> fresh PostgreSQL restore, with no cloud calls."""
import hashlib
import json
import os
from pathlib import Path
import secrets
import subprocess
import tarfile
import tempfile
import time
import ops


def main():
    source = 'mh-backup-source-' + secrets.token_hex(6)
    with tempfile.TemporaryDirectory(prefix='mh-backup-smoke-') as temp:
        scratch = Path(temp)
        identity = scratch / 'identity.txt'
        ops.run(['age-keygen', '-o', str(identity)])
        recipient = ops.run(['age-keygen', '-y', str(identity)], capture=True).decode().strip()
        ops.run(['docker', 'run', '-d', '--name', source, '--network', 'none',
                 '-e', 'POSTGRES_PASSWORD=' + secrets.token_hex(32), 'pgvector/pgvector:0.8.7-pg18-trixie'])
        try:
            for _ in range(60):
                if subprocess.run(['docker', 'exec', source, 'pg_isready', '-U', 'postgres'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0: break
                time.sleep(1)
            ops.run(['docker', 'exec', source, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-c',
                     'create table meetings(id int primary key); create table document_files(id int primary key); insert into meetings values(42);'])
            with (scratch / 'database.dump').open('wb') as stream:
                ops.run(['docker', 'exec', source, 'pg_dump', '-U', 'postgres', '-Fc'], stdout=stream)
            (scratch / 'pdfs').mkdir()
            (scratch / 'pdfs/synthetic.pdf').write_bytes(b'%PDF-1.4\nsynthetic fixture\n%%EOF')
            (scratch / 'smoke.json').write_text(json.dumps({'meetings': 1, 'document_files': 0}))
            (scratch / 'manifest.json').write_text(json.dumps({name: hashlib.sha256((scratch / name).read_bytes()).hexdigest()
                for name in ['database.dump', 'pdfs/synthetic.pdf', 'smoke.json']}))
            with tarfile.open(scratch / 'snapshot.tar', 'w') as tar:
                for name in ['database.dump', 'pdfs', 'manifest.json', 'smoke.json']: tar.add(scratch / name, arcname=name)
            ops.run(['age', '-r', recipient, '-o', str(scratch / 'snapshot.tar.age'), str(scratch / 'snapshot.tar')])
            ops.restore({}, str(scratch / 'snapshot.tar.age'), str(identity))
            print('Encrypted backup/restore smoke passed with synthetic fixture.')
        finally:
            ops.run(['docker', 'rm', '-fv', source])


if __name__ == '__main__':
    try: main()
    except Exception:
        print('Backup/restore smoke failed; no content or secrets emitted.')
        raise SystemExit(1)
