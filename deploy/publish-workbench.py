#!/usr/bin/python3
import fcntl
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path('/opt/muchen-label-print')
ENTRIES = ('/label-workbench/', '/parts/label-workbench/')
MAX_BYTES = 32 * 1024 * 1024


def unpack(archive_path, dist):
    with zipfile.ZipFile(archive_path) as archive:
        entries = archive.infolist()
        names = {entry.filename for entry in entries}
        if len(entries) != len(names) or 'index.html' not in names:
            raise ValueError('Invalid workbench archive')
        if sum(entry.file_size for entry in entries) > MAX_BYTES:
            raise ValueError('Unpacked archive exceeds size limit')
        for entry in entries:
            name = entry.filename
            if name not in {'index.html', '.vite/license.md'} and not re.fullmatch(
                r'assets/[A-Za-z0-9_][A-Za-z0-9_.-]*', name
            ):
                raise ValueError(f'Unexpected archive entry: {name}')
            destination = dist / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(entry) as source, destination.open('xb') as target:
                shutil.copyfileobj(source, target)
        assets = sorted(name for name in names if name.startswith('assets/'))
        if not assets:
            raise ValueError('No workbench assets')
        return assets


def retain_previous_assets(previous, release, assets):
    manifest = previous / 'assets.txt'
    if manifest.is_file():
        previous_assets = manifest.read_text().splitlines()
    else:
        previous_assets = sorted(f'assets/{asset.name}' for asset in (previous / 'dist/assets').iterdir()
                                 if asset.is_file())
    for name in previous_assets:
        if not re.fullmatch(r'assets/[A-Za-z0-9_][A-Za-z0-9_.-]*', name):
            raise ValueError(f'Unexpected previous asset: {name}')
        if name not in assets:
            shutil.copyfile(previous / 'dist' / name, release / 'dist' / name)


def switch_current(target, stage):
    link = stage / 'current'
    link.symlink_to(target)
    link.replace(ROOT / 'current')


def check_http(release, assets, hostname):
    checks = {asset: hashlib.sha256((release / 'dist' / asset).read_bytes()).digest()
              for asset in ('index.html', *assets)}
    for entry in ENTRIES:
        for asset, expected in checks.items():
            path = entry if asset == 'index.html' else entry + asset
            query = '?source=parts' if entry.startswith('/parts/') else '?source=platform'
            response = subprocess.check_output([
                '/usr/bin/curl', '--fail', '--silent', '--show-error', '--max-time', '8',
                '--noproxy', '*', '--resolve', f'{hostname}:443:127.0.0.1',
                '--header', 'Cache-Control: no-cache', f'https://{hostname}{path}{query}',
            ])
            if hashlib.sha256(response).digest() != expected:
                raise RuntimeError(f'Unexpected content at {path}')


def publish(commit, hostname):
    with tempfile.TemporaryDirectory(prefix='.publish-', dir=ROOT / 'releases') as temporary:
        stage = Path(temporary)
        archive_path = stage / 'dist.zip'
        with archive_path.open('wb') as archive:
            archive.write(sys.stdin.buffer.read(MAX_BYTES + 1))
        if archive_path.stat().st_size > MAX_BYTES:
            raise ValueError('Upload exceeds size limit')
        staged_release = stage / 'release'
        assets = unpack(archive_path, staged_release / 'dist')
        (staged_release / 'assets.txt').write_text('\n'.join(assets) + '\n')

        with (ROOT / '.publish.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            previous = (ROOT / 'current').resolve(strict=True)
            retain_previous_assets(previous, staged_release, assets)
            release = ROOT / 'releases' / f'{commit}-{stage.name.removeprefix(".publish-")}'
            staged_release.rename(release)
            switch_current(release, stage)
            try:
                check_http(release, assets, hostname)
            except BaseException:
                switch_current(previous, stage)
                print(f'Rolled back to {previous.name}', file=sys.stderr)
                raise
            print(f'Published {commit}; both workbench routes verified')


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit('Usage: muchen-label-print-publish <commit SHA> <HTTPS hostname>')
    commit, hostname = sys.argv[1:]
    if not re.fullmatch(r'[0-9a-f]{40}', commit) or not re.fullmatch(
        r'[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+', hostname
    ):
        sys.exit('Expected a Git commit SHA and an HTTPS hostname')
    os.umask(0o022)
    publish(commit, hostname)
