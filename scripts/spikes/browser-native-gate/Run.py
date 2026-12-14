"""Run only the owned browser native fixture; never launch the product desktop."""
import argparse, os, pathlib, shutil, subprocess, sys, tempfile, time
from Capture import capture
sys.stdout.reconfigure(encoding='utf-8', errors='replace')
sys.stderr.reconfigure(encoding='utf-8', errors='replace')

REPO = pathlib.Path(__file__).resolve().parents[3]
FIXTURE = pathlib.Path(__file__).resolve().parent
parser = argparse.ArgumentParser()
parser.add_argument('--mode', choices=['tauri', 'raw', 'raw-cdp', 'g1b', 'product-g1b', 'product-dock', 'product-profile', 'control-proof', 'controller-proof', 'all'], default='tauri')
parser.add_argument('--no-build', action='store_true')
parser.add_argument('--build-only',action='store_true')
parser.add_argument('--manifest')
parser.add_argument('--owned-root')
parser.add_argument('--retain-profile',action='store_true')
args = parser.parse_args()
os.chdir(REPO)
scratch = REPO / '.tmp'
scratch.mkdir(exist_ok=True)
if not args.no_build and args.mode in ['product-dock','product-profile']:
    subprocess.run([sys.executable,str(FIXTURE / 'Bounded.py'),'browser-g2-ui-build','100',shutil.which('bun'),str(REPO / 'apps/agent-harness-app/node_modules/vite/bin/vite.js'),'build','--config',str(FIXTURE / 'G2.vite.ts')],check=True,timeout=115)
if not args.no_build:
    build_env = dict(os.environ, CARGO_TARGET_DIR=str(scratch / 'browser-gate-target'))
    build = subprocess.run([sys.executable, str(FIXTURE / 'Bounded.py'), 'browser-gate-build', '600',
                            shutil.which('cargo'), 'build', '--offline', '--locked', '--manifest-path', str(FIXTURE / 'Cargo.toml')],
                           env=build_env, timeout=630)
    if build.returncode:
        sys.exit(build.returncode)

if args.build_only:
    sys.exit(0)

codes = []
for mode in ['tauri', 'raw', 'raw-cdp'] if args.mode == 'all' else [args.mode]:
    if args.owned_root:
        assert mode == 'product-profile'
        root = pathlib.Path(args.owned_root).resolve()
        assert root.parent == scratch.resolve() and root.name.startswith('browser-gate-run-product-profile-')
        assert (root / 'profile-fixture-owned.json').read_text(encoding='utf-8').strip() == 'task_0e29ab6f6131'
    else:
        root = pathlib.Path(tempfile.mkdtemp(prefix='browser-gate-run-' + mode + '-', dir=scratch))
    assert not args.retain_profile or mode == 'product-profile'
    keep = {'PATH','SYSTEMROOT','WINDIR','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','COMSPEC',
            'PATHEXT','SYSTEMDRIVE','PROGRAMFILES','PROGRAMFILES(X86)','PROGRAMDATA'}
    env = {key:value for key,value in os.environ.items() if key.upper() in keep}
    env['BROWSER_GATE_DATA'] = str(root)
    if mode in ['g1b','product-g1b','product-profile']:
        manifest = pathlib.Path(args.manifest).resolve()
        assert manifest.is_relative_to(scratch)
        env['BROWSER_GATE_PROFILE_MANIFEST' if mode == 'product-profile' else 'BROWSER_GATE_G1B_MANIFEST'] = str(manifest)
    log = root / 'native.log'
    start = time.monotonic()
    next_progress = start + 15
    print(f'[0.0s] {mode} native fixture; owned data/log root={root}', flush=True)
    with log.open('w', encoding='utf-8') as output:
        command = [str(scratch / 'browser-gate-target/debug/browser-native-gate.exe')]
        if mode.startswith('raw') or mode in ['g1b','product-g1b','product-dock','product-profile','control-proof','controller-proof']:
            command.append('--' + mode)
        child = subprocess.Popen(command, env=env, stdout=output, stderr=subprocess.STDOUT,
                                 creationflags=subprocess.CREATE_NO_WINDOW)
        (root / "native-host.pid").write_text(str(child.pid),encoding="utf-8")
        captured = False
        phase_captures = set()
        try:
            while child.poll() is None:
                elapsed = time.monotonic() - start
                if elapsed > (105 if mode == 'product-profile' else 90 if mode == 'product-dock' else 45):
                    raise subprocess.TimeoutExpired(command, 45)
                if elapsed > 8 and not captured:
                    captured = capture(child.pid, root / 'native-window.png')
                if mode in ['product-dock','product-profile']:
                    native_text = log.read_text(encoding='utf-8',errors='replace')
                    progress_lines = [line for line in native_text.splitlines() if line.startswith('G2 shell:')]
                    latest_phase = progress_lines[-1] if progress_lines else ''
                    for marker in ['G7 native rounded corners','G7 maximize','G7 radius token override','G7 fallback corners']:
                        if marker in latest_phase and marker not in phase_captures:
                            if capture(child.pid, root / (marker.replace(' ', '-') + '.png')):
                                phase_captures.add(marker)
                    for marker,name in [('dock drag lease hides native composition','drag'),('real dialog hides native HWND surfaces','dialog'),('real menu hides native HWND surfaces','menu'),('G6 real native Ctrl+K opens palette after hiding content','app-palette'),('G6 real floating widget hides only its measured native overlap','app-floating'),('G6 real fallback presentation keeps exactly one native browser visible','app-fallback'),('G6 anonymous HTTPS Google opens in a real native main document','app-https'),('G6 real Boot restart overlay waits for native teardown','app-restart')]:
                        if marker in latest_phase and name not in phase_captures:
                            if capture(child.pid, root / ('native-' + name + '.png')):
                                phase_captures.add(name)

                if time.monotonic() >= next_progress:
                    print(f'[{elapsed:.1f}s] {mode} native observation\n' + log.read_text(encoding='utf-8',errors='replace')[-1600:], flush=True)
                    next_progress = time.monotonic() + 15
                time.sleep(.25)
        except BaseException:
            subprocess.run(['taskkill', '/PID', str(child.pid), '/T', '/F'], capture_output=True, timeout=10)
            print(f'STALE: {mode} fixture; owned process tree stopped', flush=True)
            raise
    print(log.read_text(encoding='utf-8', errors='replace'), flush=True)
    print(f'[{time.monotonic()-start:.1f}s] {mode} exit={child.returncode}; native capture={captured}', flush=True)
    # Keep the log, image and synthetic JSON report; remove only this run's browser data.
    for folder in [] if args.retain_profile else ['shell', 'content', 'raw-content', 'raw-https', 'browser-profiles', 'browser-automation']:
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
    print(f'[{time.monotonic()-start:.1f}s] owned browser profile data '+('retained for bounded restart proof' if args.retain_profile else 'removed')+'; evidence retained', flush=True)
    if mode in ['g1b','product-g1b']:
        import json
        (pathlib.Path(args.manifest).parent / 'native-observation.json').write_text(json.dumps({
            'exitCode': child.returncode, 'logPath': str(log), 'imagePath': str(root / 'native-window.png'), 'captured': captured }), encoding='utf-8')
    codes.append(child.returncode)
sys.exit(next((code for code in codes if code), 0))
