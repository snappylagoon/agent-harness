"""Synthetic positive controls for the native AppContainer probe; no real endpoints."""
import argparse
import os
import pathlib
import socket
import subprocess
import threading
import time

parser = argparse.ArgumentParser()
parser.add_argument('mode', choices=['node', 'restricted_setup', 'restricted_setup_desktop', 'restricted_access', 'restricted_version_warmup', 'restricted_node', 'restricted_node_desktop', 'restricted_node_win32k', 'browser', 'browser_local', 'browser_local_no_crashpad', 'browser_local_disable_reporter', 'browser_direct', 'browser_native', 'browser_native_full', 'browser_native_full_no_crashpad', 'deadline', 'cancel', 'spawn_ignore', 'spawn_pipe', 'spawn_files', 'spawn_local', 'native_pipe'])
args = parser.parse_args()
root = pathlib.Path(__file__).resolve().parents[3]
fixture = root / '.tmp/playwright-runtime-fixture'
env = {key: os.environ[key] for key in ['SystemRoot', 'TEMP', 'TMP'] if key in os.environ}
control = None
listener = socket.socket()
listener.settimeout(.1)
accepted = []
stopping = threading.Event()


def serve():
    while not stopping.is_set():
        try:
            connection, _ = listener.accept()
            accepted.append(True)
            connection.close()
        except socket.timeout:
            continue


server = None
start = time.monotonic()
child = None
try:
    control = subprocess.Popen([str(fixture / 'node.exe'), '-e', 'setInterval(()=>{},1000)'], env=env, cwd=fixture, creationflags=subprocess.CREATE_NO_WINDOW)
    listener.bind(('127.0.0.1', 0))
    listener.listen()
    server = threading.Thread(target=serve)
    server.start()
    port = listener.getsockname()[1]
    (fixture / 'network-port.txt').write_text(str(port))
    with socket.create_connection(('127.0.0.1', port), timeout=1):
        pass
    for path in [fixture / 'scratch/phase.log', fixture / 'scratch/cleanup-proof.json', fixture / 'cancel.request']:
        path.unlink(missing_ok=True)
    print('[0.0s] positive-control loopback listener and unrelated owned Node started', flush=True)
    child = subprocess.Popen(['powershell', '-NoProfile', '-File', str(pathlib.Path(__file__).with_suffix('.ps1')), '-Mode', args.mode], cwd=root)
    if args.mode == 'cancel':
        phase = fixture / 'scratch/phase.log'
        while child.poll() is None:
            if phase.exists() and 'nested child spawned' in phase.read_text():
                # The worker must be looping before the external cancellation signal.
                time.sleep(.2)
                (fixture / 'cancel.request').write_text('synthetic-supervisor-stop')
                print(f'[{time.monotonic()-start:.1f}s] external supervisor cancellation sent', flush=True)
                break
            if time.monotonic()-start > 10:
                raise TimeoutError('STALE: nested child did not reach cancellation fixture')
            time.sleep(.05)
    code = child.wait(timeout=60 if args.mode.startswith('restricted_') else 30)
    if control.poll() is not None:
        raise AssertionError('Unrelated synthetic Node was stopped')
    print(f'[{time.monotonic()-start:.1f}s] unrelated synthetic Node survived; loopback accepted={len(accepted)} (one positive control)', flush=True)
    if (args.mode == 'node' or args.mode.startswith('restricted_node')) and len(accepted) != 1:
        raise AssertionError('AppContainer reached the controlled loopback endpoint')
    raise SystemExit(code)
finally:
    if child is not None and child.poll() is None:
        subprocess.run(['taskkill', '/PID', str(child.pid), '/T', '/F'], timeout=10, capture_output=True)
        child.wait(timeout=5)
    if control is not None:
        control.terminate()
        control.wait(timeout=5)
    stopping.set()
    if server is not None:
        server.join(timeout=2)
    listener.close()
    for path in [fixture / 'network-port.txt', fixture / 'cancel.request']:
        path.unlink(missing_ok=True)
