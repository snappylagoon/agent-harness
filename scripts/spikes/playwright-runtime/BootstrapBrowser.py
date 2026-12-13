"""Explicit task-local browser download; never called by run or probe admission."""
import hashlib
import json
import os
import pathlib
import subprocess

root = pathlib.Path(__file__).resolve().parents[3]
fixture = root / '.tmp/playwright-runtime-fixture'
pins = json.loads((root / 'packages/playwright-runner/runtime-manifest.json').read_text())
node = fixture / 'node.exe'
if hashlib.sha256(node.read_bytes()).hexdigest() != pins['node_artifacts']['win32-x64']['sha256']:
    raise ValueError('Node digest mismatch')
for package in pins['packages']:
    if json.loads((fixture / 'node_modules' / package / 'package.json').read_text())['version'] != pins['playwright_version']:
        raise ValueError('Playwright version mismatch')
env = {key: os.environ[key] for key in ['SystemRoot', 'TEMP', 'TMP'] if key in os.environ}
env['PLAYWRIGHT_BROWSERS_PATH'] = str(fixture / 'browsers')
print('[0.0s] explicit browser bootstrap: pinned Chromium only, task cache only', flush=True)
subprocess.run([str(node), str(fixture / 'node_modules/playwright/cli.js'), 'install', 'chromium'], env=env, cwd=fixture, check=True, timeout=180)
print('browser downloaded; runtime remains gated pending isolation acceptance', flush=True)
