"""Run only the owned browser native fixture; never launch the product desktop."""
import argparse, os, pathlib, shutil, subprocess, sys, tempfile, time
from Capture import capture
sys.stdout.reconfigure(encoding='utf-8', errors='replace')
sys.stderr.reconfigure(encoding='utf-8', errors='replace')

REPO = pathlib.Path(__file__).resolve().parents[3]
FIXTURE = pathlib.Path(__file__).resolve().parent
parser = argparse.ArgumentParser()
parser.add_argument('--mode', choices=['tauri', 'raw', 'raw-cdp', 'g1b', 'all'], default='tauri')
parser.add_argument('--no-build', action='store_true')
parser.add_argument('--manifest')
args = parser.parse_args()
os.chdir(REPO)
scratch = REPO / '.tmp'
scratch.mkdir(exist_ok=True)
if not args.no_build:
    build_env = dict(os.environ, CARGO_TARGET_DIR=str(scratch / 'browser-gate-target'))
    build = subprocess.run([sys.executable, str(FIXTURE / 'Bounded.py'), 'browser-gate-build', '600',
                            shutil.which('cargo'), 'build', '--offline', '--locked', '--manifest-path', str(FIXTURE / 'Cargo.toml')],
                           env=build_env, timeout=630)
    if build.returncode:
        sys.exit(build.returncode)

codes = []
for mode in ['tauri', 'raw', 'raw-cdp'] if args.mode == 'all' else [args.mode]:
    root = pathlib.Path(tempfile.mkdtemp(prefix='browser-gate-run-' + mode + '-', dir=scratch))
    keep = {'PATH','SYSTEMROOT','WINDIR','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','COMSPEC',
            'PATHEXT','SYSTEMDRIVE','PROGRAMFILES','PROGRAMFILES(X86)','PROGRAMDATA'}
    env = {key:value for key,value in os.environ.items() if key.upper() in keep}
    env['BROWSER_GATE_DATA'] = str(root)
    if mode == 'g1b':
        manifest = pathlib.Path(args.manifest).resolve()
        assert manifest.is_relative_to(scratch)
        env['BROWSER_GATE_G1B_MANIFEST'] = str(manifest)
    log = root / 'native.log'
    start = time.monotonic()
    print(f'[0.0s] {mode} native fixture; owned data/log root={root}', flush=True)
    with log.open('w', encoding='utf-8') as output:
        command = [str(scratch / 'browser-gate-target/debug/browser-native-gate.exe')]
        if mode.startswith('raw') or mode == 'g1b':
            command.append('--' + mode)
        child = subprocess.Popen(command, env=env, stdout=output, stderr=subprocess.STDOUT,
                                 creationflags=subprocess.CREATE_NO_WINDOW)
        captured = False
        try:
            while child.poll() is None:
                elapsed = time.monotonic() - start
                if elapsed > 45:
                    raise subprocess.TimeoutExpired(command, 45)
                if elapsed > 8 and not captured:
                    captured = capture(child.pid, root / 'native-window.png')
                time.sleep(.25)
        except BaseException:
            subprocess.run(['taskkill', '/PID', str(child.pid), '/T', '/F'], capture_output=True, timeout=10)
            print(f'STALE: {mode} fixture; owned process tree stopped', flush=True)
            raise
    print(log.read_text(encoding='utf-8', errors='replace'), flush=True)
    print(f'[{time.monotonic()-start:.1f}s] {mode} exit={child.returncode}; native capture={captured}', flush=True)
    # Keep the log, image and synthetic JSON report; remove only this run's browser data.
    for folder in ['shell', 'content', 'raw-content', 'raw-https']:
        profile = root / folder
        assert profile.resolve().is_relative_to(root.resolve()) and root.parent == scratch
        cleanup_deadline = time.monotonic() + 8
        while profile.exists():
            try:
                shutil.rmtree(profile)
            except OSError as error:
                # WebView2 may still release/write its disposable UDF after host exit.
                if getattr(error, 'winerror', None) not in [5, 32, 145]:
                    raise
                if time.monotonic() >= cleanup_deadline:
                    raise RuntimeError(f'STALE: owned fixture profile cleanup {profile}')
                time.sleep(.25)
    print(f'[{time.monotonic()-start:.1f}s] owned browser profile data removed; evidence retained', flush=True)
    if mode == 'g1b':
        import json
        (pathlib.Path(args.manifest).parent / 'native-observation.json').write_text(json.dumps({
            'exitCode': child.returncode, 'logPath': str(log), 'imagePath': str(root / 'native-window.png'), 'captured': captured }), encoding='utf-8')
    codes.append(child.returncode)
sys.exit(next((code for code in codes if code), 0))
