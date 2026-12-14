"""Run the explicit signed SDK proof with task-local host state and no engine env."""
import argparse
import os
import pathlib
import shutil
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument('mode', choices=['probe', 'version', 'browser', 'browser_full', 'native', 'native_control_omission', 'access', 'cancel', 'deadline'])
args = parser.parse_args()
root = pathlib.Path(__file__).resolve().parents[3]
fixture = root / '.tmp/playwright-mxc-fixture'
shutil.copyfile(pathlib.Path(__file__).with_suffix('.mjs'), fixture / 'ProbeMxc.mjs')
shutil.copyfile(pathlib.Path(__file__).with_name('MxcWorker.cjs'), root / '.tmp/playwright-runtime-fixture/mxc-worker.cjs')
for package in ['koffi', '@koromix/koffi-win32-x64']:
    shutil.copytree(fixture / 'node_modules' / package, root / '.tmp/playwright-runtime-fixture/node_modules' / package, dirs_exist_ok=True)
state = fixture / 'host-state'
state.mkdir(exist_ok=True)
env = {key: os.environ[key] for key in ['SystemRoot', 'SystemDrive'] if key in os.environ}
env.update({key: str(state) for key in ['USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP']})
node = root / '.tmp/playwright-runtime-fixture/node.exe'
print('[0.0s] exact Node24 task bootstrap + signed MXC1.2 proof; isolated host state; inherited engine env omitted', flush=True)
if args.mode.startswith('native'):
    print('[0.0s] fixed native window-station host control; no browser, script input or existing UI mutation', flush=True)
    control = subprocess.run([str(node), str(root / '.tmp/playwright-runtime-fixture/mxc-worker.cjs'), 'native'], env=env, cwd=fixture, timeout=10, capture_output=True, text=True)
    print(control.stdout, flush=True)
    if control.returncode or control.stderr or control.stdout.count('"error":0') != 2:
        raise RuntimeError('Native host control did not succeed')
result = subprocess.run([str(node), str(fixture / 'ProbeMxc.mjs'), args.mode], env=env, cwd=fixture, timeout=40)
raise SystemExit(result.returncode)
