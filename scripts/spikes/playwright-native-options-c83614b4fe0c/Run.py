"""Synthetic negative boundary controls; no browser/profile/ACL or production access."""
import json
import os
import pathlib
import socket
import subprocess
import threading
import time
import uuid

ROOT = pathlib.Path(__file__).resolve().parents[3]
DEST = ROOT / '.tmp/playwright-native-options-c83614b4fe0c'


def main():
    started = time.monotonic()
    owned = DEST / ('token-' + uuid.uuid4().hex)
    owned.mkdir(parents=True)
    outside = owned / 'outside-grant.txt'
    outside.write_text('synthetic-outside-canary')
    messages = []
    stop = threading.Event()
    listener = socket.socket()
    listener.bind(('127.0.0.1', 0))
    listener.listen(4)
    listener.settimeout(.2)

    def receive():
        while not stop.is_set():
            try:
                connection, _ = listener.accept()
            except socket.timeout:
                continue
            except OSError:
                return
            with connection:
                connection.settimeout(1)
                messages.append(connection.recv(128).decode('ascii'))

    thread = threading.Thread(target=receive, name='native-options-c83614b4fe0c-listener')
    thread.start()
    try:
        print('[0.0s] synthetic low integrity/restricted-token controls; 20s deadline', flush=True)
        shell = pathlib.Path(os.environ['SystemRoot']) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
        env = {key: os.environ[key] for key in ['SystemRoot', 'SystemDrive', 'WINDIR', 'TEMP', 'TMP'] if key in os.environ}
        result = subprocess.run([str(shell), '-NoProfile', '-NonInteractive', '-File', str(pathlib.Path(__file__).with_name('Probe.ps1')), '-OutsideFile', str(outside), '-Port', str(listener.getsockname()[1])], env=env, capture_output=True, text=True, timeout=20)
        print(result.stdout, end='', flush=True)
        if result.returncode:
            raise RuntimeError(result.stderr)
        rows = [json.loads(line) for line in result.stdout.splitlines() if line.startswith('{')]
        assert len(rows) == 3
        for row in rows:
            assert row['app_container'] == 0
            assert row['read_outside'] and row['connect_loopback'], row
            assert row['write_outside'] == (row['mode'] == 'privileges_only'), row
        assert outside.read_text() == 'synthetic-outside-canary'
    finally:
        stop.set()
        listener.close()
        thread.join(timeout=2)
        assert not thread.is_alive(), 'STALE: listener cleanup exceeded 2s'
        outside.unlink()
        owned.rmdir()
    assert messages == ['synthetic-token-control'] * 3, messages
    receipt = {'cases': rows, 'listener_markers': len(messages), 'cleanup': {'listener_stopped': True, 'synthetic_root_removed': not owned.exists(), 'child_exit_code': result.returncode}, 'elapsed_seconds': round(time.monotonic()-started, 3)}
    (DEST / 'token-receipt.json').write_text(json.dumps(receipt, indent=2))
    print(f'[{time.monotonic()-started:.1f}s] three counterexamples asserted; child exited, listener stopped, synthetic root removed', flush=True)


if __name__ == '__main__':
    main()
