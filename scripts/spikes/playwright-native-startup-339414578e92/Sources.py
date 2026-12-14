"""Bounded pinned source snapshots; never a source checkout or build."""
import base64
import hashlib
import json
import pathlib
import time
import urllib.request

DEST = pathlib.Path(__file__).resolve().parents[3] / '.tmp/playwright-native-startup-339414578e92/sources'
CHROMIUM = 'https://chromium.googlesource.com/chromium/src/+/160.0.8195.19/'
MXC = 'https://raw.githubusercontent.com/microsoft/mxc/v1.2.0/'
FILES = {
    'sandbox.cc': CHROMIUM + 'sandbox/policy/sandbox.cc?format=TEXT',
    'broker_services.cc': CHROMIUM + 'sandbox/win/src/broker_services.cc?format=TEXT',
    'alternate_desktop.cc': CHROMIUM + 'sandbox/win/src/alternate_desktop.cc?format=TEXT',
    'window.cc': CHROMIUM + 'sandbox/win/src/window.cc?format=TEXT',
    'ui_policy.rs': MXC + 'src/mxc-sdk/src/core/mxc_common/ui_policy.rs',
    'base_container_runner.rs': MXC + 'src/mxc-sdk/src/backends/process_container/common/base_container_runner.rs',
    'UIPolicy_Schema.md': MXC + 'docs/backends/process-container/UIPolicy_Schema.md',
}


def main():
    DEST.mkdir(parents=True, exist_ok=True)
    started = time.monotonic()
    records = []
    for name, url in FILES.items():
        if time.monotonic() - started > 100:
            raise TimeoutError('STALE: source collection deadline')
        print(f'[{time.monotonic()-started:.1f}s] fetch {name}', flush=True)
        try:
            with urllib.request.urlopen(url, timeout=10) as response:
                body = response.read(2*1024*1024+1)
            if len(body) > 2*1024*1024:
                raise ValueError('source quota')
            if '?format=TEXT' in url:
                body = base64.b64decode(body, validate=True)
            (DEST / name).write_bytes(body)
            records.append(dict(name=name, url=url, bytes=len(body), sha256=hashlib.sha256(body).hexdigest()))
        except Exception as error:
            records.append(dict(name=name, url=url, error=str(error)))
    (DEST / 'receipt.json').write_text(json.dumps(records, indent=2))
    print(json.dumps(records, indent=2))
    if any('error' in row for row in records):
        raise SystemExit(1)


if __name__ == '__main__':
    main()
