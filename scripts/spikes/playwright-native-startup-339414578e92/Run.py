"""Bounded task-owned native station differential, with an explicit host control."""
import pathlib
import shutil
import subprocess
import time

ROOT = pathlib.Path(__file__).resolve().parents[3]
TASK = ROOT / '.tmp/playwright-native-startup-339414578e92'
SOURCE = pathlib.Path(__file__).parent


def main():
    started = time.monotonic()
    for name in ['Station.cjs', 'Differential.mjs']:
        shutil.copyfile(SOURCE / name, TASK / 'sdk' / name)
    node = TASK / 'runtime/node.exe'
    print('[0.0s] host fixed native control; no personal UI accessed', flush=True)
    result = subprocess.run([str(node), str(TASK / 'sdk/Station.cjs')], timeout=10, capture_output=True, text=True)
    print(result.stdout, flush=True)
    assert result.returncode == 0, result.stderr
    assert result.stdout.count('"error":0') == 2
    (TASK / 'host-control.txt').write_text(result.stdout)
    print(f'[{time.monotonic()-started:.1f}s] handles policy differential, total native process deadline 10s each; outer 30s', flush=True)
    log = TASK / 'differential.log'
    with log.open('w') as stream:
        process = subprocess.Popen([str(node), str(TASK / 'sdk/Differential.mjs')], stdout=stream, stderr=subprocess.STDOUT)
        try:
            code = process.wait(timeout=30)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)
            raise TimeoutError('STALE: native differential outer deadline')
    print(log.read_text(), flush=True)
    assert code == 0, f'Native diagnostic failed with {code}'
    print(f'[{time.monotonic()-started:.1f}s] fixed native experiment ended', flush=True)


if __name__ == '__main__':
    main()
