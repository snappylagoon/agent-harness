"""Bounded read-only upstream source evidence. No runtime builds or user paths."""
import base64
import hashlib
import json
import pathlib
import time
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[3]
DEST = ROOT / '.tmp/playwright-native-options-c83614b4fe0c/sources'
SOURCES = {
    'crashpad_win': 'https://chromium.googlesource.com/chromium/src/+/160.0.8195.19/components/crash/core/app/crashpad_win.cc?format=TEXT',
    'headless_main': 'https://chromium.googlesource.com/chromium/src/+/160.0.8195.19/headless/app/headless_shell_main.cc?format=TEXT',
    'chrome_main': 'https://chromium.googlesource.com/chromium/src/+/160.0.8195.19/chrome/app/chrome_main_delegate.cc?format=TEXT',
    'deps': 'https://chromium.googlesource.com/chromium/src/+/160.0.8195.19/DEPS?format=TEXT',
    'crashpad_client': 'https://chromium.googlesource.com/chromium/src/+/160.0.8195.19/third_party/crashpad/crashpad/client/crashpad_client_win.cc?format=TEXT',
    'crashpad_server': 'https://chromium.googlesource.com/chromium/src/+/160.0.8195.19/third_party/crashpad/crashpad/util/win/registration_protocol_win.cc?format=TEXT',
    'crashpad_deps': 'https://chromium.googlesource.com/chromium/src/+/160.0.8195.19/third_party/crashpad/DEPS?format=TEXT',
    'elf_crash': 'https://chromium.googlesource.com/chromium/src/+/160.0.8195.19/chrome/chrome_elf/third_party_dlls/main.cc?format=TEXT',
    'elf_main': 'https://chromium.googlesource.com/chromium/src/+/160.0.8195.19/chrome/chrome_elf/chrome_elf_main.cc?format=TEXT',
    'elf_helper': 'https://chromium.googlesource.com/chromium/src/+/160.0.8195.19/chrome/chrome_elf/crash/crash_helper.cc?format=TEXT',
    'headless_delegate': 'https://chromium.googlesource.com/chromium/src/+/160.0.8195.19/headless/lib/headless_content_main_delegate.cc?format=TEXT',
    'headless_client': 'https://chromium.googlesource.com/chromium/src/+/160.0.8195.19/headless/lib/headless_crash_reporter_client.cc?format=TEXT',
    'chrome_client': 'https://chromium.googlesource.com/chromium/src/+/160.0.8195.19/chrome/app/chrome_crash_reporter_client_win.cc?format=TEXT',
    'headless_shell': 'https://chromium.googlesource.com/chromium/src/+/160.0.8195.19/headless/app/headless_shell.cc?format=TEXT',
    'crashpad_header': 'https://chromium.googlesource.com/chromium/src/+/160.0.8195.19/third_party/crashpad/crashpad/client/crashpad_client.h?format=TEXT',
}


def main():
    started = time.monotonic()
    DEST.mkdir(parents=True, exist_ok=True)
    records = []
    for name, url in SOURCES.items():
        if time.monotonic() - started > 120:
            raise TimeoutError('STALE: source collection deadline')
        print(f'[{time.monotonic()-started:.1f}s] fetching {name}', flush=True)
        try:
            with urllib.request.urlopen(url, timeout=15) as response:
                encoded = response.read(2 * 1024 * 1024 + 1)
                if len(encoded) > 2 * 1024 * 1024:
                    raise ValueError('source quota')
            body = base64.b64decode(encoded, validate=True)
            (DEST / (name + '.cc')).write_bytes(body)
            records.append(dict(name=name, url=url, sha256=hashlib.sha256(body).hexdigest(), bytes=len(body)))
            print(f'[{time.monotonic()-started:.1f}s] saved {name}: {len(body)} bytes', flush=True)
        except Exception as error:
            records.append(dict(name=name, url=url, error=str(error)))
            print(f'[{time.monotonic()-started:.1f}s] failed {name}: {error}', flush=True)
    (DEST / 'receipt.json').write_text(json.dumps(records, indent=2))
    if any('error' in row for row in records):
        raise SystemExit(1)


if __name__ == '__main__':
    main()
