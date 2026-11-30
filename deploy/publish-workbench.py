#!/usr/bin/python3
import base64
import binascii
import fcntl
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile

ROOT = Path('/opt/muchen-label-print')
ENTRIES = ('/label-workbench/', '/parts/label-workbench/')
MAX_BYTES = 32 * 1024 * 1024
MAX_REQUEST_AGE = 300
SIGNERS = '/etc/muchen-label-print/allowed_signers'
NAMESPACE = 'muchen-label-print-release'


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


def check_http(release, assets):
    hostname = os.environ['LABEL_DEPLOY_HOSTNAME']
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


def publish(commit, archive_body, timestamp):
    with tempfile.TemporaryDirectory(prefix='.publish-', dir=ROOT / 'releases') as temporary:
        stage = Path(temporary)
        archive_path = stage / 'dist.zip'
        archive_path.write_bytes(archive_body)
        staged_release = stage / 'release'
        assets = unpack(archive_path, staged_release / 'dist')
        (staged_release / 'assets.txt').write_text('\n'.join(assets) + '\n')

        with (ROOT / '.publish.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            last_request = ROOT / '.last-request'
            if last_request.exists() and timestamp <= int(last_request.read_text()):
                raise ValueError('Release request was already used or superseded')
            previous = (ROOT / 'current').resolve(strict=True)
            retain_previous_assets(previous, staged_release, assets)
            release = ROOT / 'releases' / f'{commit}-{stage.name.removeprefix(".publish-")}'
            staged_release.rename(release)
            switch_current(release, stage)
            try:
                check_http(release, assets)
                stamp = stage / 'timestamp'
                stamp.write_text(str(timestamp))
                stamp.replace(last_request)
            except BaseException:
                switch_current(previous, stage)
                print(f'Rolled back to {previous.name}', file=sys.stderr)
                raise
            print(f'Published {commit}; both workbench routes verified')


def verify_signature(commit, digest, timestamp, signature):
    message = f'{commit}\n{digest}\n{timestamp}\n'.encode()
    with tempfile.TemporaryDirectory(prefix='label-signature-') as temporary:
        signature_path = Path(temporary) / 'signature'
        signature_path.write_bytes(signature)
        result = subprocess.run([
            '/usr/bin/ssh-keygen', '-Y', 'verify', '-f', SIGNERS,
            '-I', 'github-actions', '-n', NAMESPACE, '-s', str(signature_path),
        ], input=message, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
        return result.returncode == 0


class ReleaseHandler(BaseHTTPRequestHandler):
    def respond(self, status, body):
        payload = (body + '\n').encode()
        self.send_response(status)
        self.send_header('Content-Type', 'text/plain; charset=utf-8')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_POST(self):
        if self.path != '/':
            self.respond(404, 'Unknown route')
            return
        commit = self.headers.get('X-Release-Commit', '')
        sent_at = self.headers.get('X-Release-Timestamp', '')
        digest = self.headers.get('X-Release-SHA256', '')
        signature_header = self.headers.get('X-Release-Signature', '')
        length = self.headers.get('Content-Length', '')
        if not (re.fullmatch('[0-9a-f]{40}', commit) and
                re.fullmatch('[0-9]{1,12}', sent_at) and
                re.fullmatch('[0-9a-f]{64}', digest) and
                0 < len(signature_header) <= 1024 and
                re.fullmatch('[0-9]{1,8}', length) and 0 < int(length) <= MAX_BYTES):
            self.respond(400, 'Invalid release request')
            return
        timestamp = int(sent_at)
        if abs(time.time() - timestamp) > MAX_REQUEST_AGE:
            self.respond(403, 'Expired release request')
            return
        try:
            signature = base64.b64decode(signature_header, validate=True)
        except binascii.Error:
            self.respond(403, 'Invalid release signature')
            return
        if not verify_signature(commit, digest, timestamp, signature):
            self.respond(403, 'Invalid release signature')
            return

        self.connection.settimeout(20)
        archive = self.rfile.read(int(length))
        if hashlib.sha256(archive).hexdigest() != digest:
            self.respond(400, 'Archive checksum mismatch')
            return
        try:
            publish(commit, archive, timestamp)
        except (ValueError, zipfile.BadZipFile) as error:
            self.log_error('%s', error)
            self.respond(400, 'Rejected release')
        except Exception as error:
            self.log_error('%s', error)
            self.respond(500, 'Release verification failed')
        else:
            self.respond(200, f'Published {commit}; both workbench routes verified')


if __name__ == '__main__':
    os.umask(0o022)
    HTTPServer(('127.0.0.1', 8767), ReleaseHandler).serve_forever()
