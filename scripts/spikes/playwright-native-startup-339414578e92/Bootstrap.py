"""Explicit, task-local synthetic bootstrap. Never imported or called by run admission."""
import base64
import hashlib
import io
import json
import pathlib
import subprocess
import sys
import tarfile
import time
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[3]
DEST = ROOT / '.tmp' / 'playwright-native-startup-339414578e92' / 'runtime'
PINS = json.loads((ROOT / 'packages/playwright-runner/runtime-manifest.json').read_text())
START = time.monotonic()


def progress(message):
    print(f'[{time.monotonic()-START:.1f}s] {message}', flush=True)


def fetch(url, algorithm, expected):
    progress('download ' + url)
    digest, body = hashlib.new(algorithm), bytearray()
    with urllib.request.urlopen(url, timeout=30) as response:
        while chunk := response.read(1024 * 1024):
            if time.monotonic() - START > 180:
                raise TimeoutError('STALE: bootstrap total deadline')
            digest.update(chunk)
            body.extend(chunk)
            if len(body) > 160 * 1024 * 1024:
                raise ValueError('download exceeds bootstrap ceiling')
    if digest.digest() != expected:
        raise ValueError('artifact digest mismatch: ' + url)
    return bytes(body)


def main():
    if sys.platform != 'win32':
        raise ValueError('this synthetic bootstrap currently supports Windows x64 only')
    if DEST.exists():
        raise ValueError('task fixture already exists; inspect/remove the exact owned path before a new bootstrap')
    DEST.mkdir(parents=True)
    (DEST / 'package.json').write_text(json.dumps({'private': True, 'type': 'commonjs'}))
    node = PINS['node_artifacts']['win32-x64']
    (DEST / 'node.exe').write_bytes(fetch(node['url'], 'sha256', bytes.fromhex(node['sha256'])))
    progress('verified Node ' + subprocess.check_output([str(DEST / 'node.exe'), '--version'], timeout=10).decode().strip())
    for package, integrity in PINS['packages'].items():
        short = package.split('/')[-1]
        url = f'https://registry.npmjs.org/{package}/-/{short}-{PINS["playwright_version"]}.tgz'
        content = fetch(url, 'sha512', base64.b64decode(integrity.removeprefix('sha512-')))
        package_root = DEST / 'node_modules' / package
        package_root.mkdir(parents=True)
        with tarfile.open(fileobj=io.BytesIO(content), mode='r:gz') as archive:
            members = archive.getmembers()
            if len(members) > 5000 or sum(m.size for m in members) > 64 * 1024 * 1024:
                raise ValueError('package extraction quota')
            for member in members:
                parts = pathlib.PurePosixPath(member.name).parts
                if not parts or parts[0] != 'package' or '..' in parts or '\\' in member.name:
                    raise ValueError('unsafe package member')
                destination = package_root.joinpath(*parts[1:])
                if member.isdir():
                    destination.mkdir(parents=True, exist_ok=True)
                elif member.isfile():
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    destination.write_bytes(archive.extractfile(member).read())
                else:
                    raise ValueError('package link or special file rejected')
        metadata = json.loads((package_root / 'package.json').read_text())
        if metadata['version'] != PINS['playwright_version']:
            raise ValueError('package version mismatch')
        progress('verified ' + package + '@' + metadata['version'])
    browsers = json.loads((DEST / 'node_modules/playwright-core/browsers.json').read_text())
    for name in ['chromium', 'chromium-headless-shell']:
        browser = next(b for b in browsers['browsers'] if b['name'] == name)
        if browser['revision'] != PINS['chromium_revision'] or browser['browserVersion'] != PINS['chromium_version']:
            raise ValueError('browser manifest mismatch')
    progress('verified pinned browser manifest; browser download intentionally separate and not activated')
    (DEST / 'bootstrap-receipt.json').write_text(json.dumps({
        'node_version': PINS['node_version'], 'playwright_version': PINS['playwright_version'],
        'chromium_revision': PINS['chromium_revision'], 'browser_installed': False,
        'isolation_verified': False,
    }, indent=2))


if __name__ == '__main__':
    main()
