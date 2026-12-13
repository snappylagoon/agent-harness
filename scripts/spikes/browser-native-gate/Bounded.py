"""Bound a fixture check and retain elapsed progress in a task-owned log."""
import os, pathlib, subprocess, sys, time

sys.stdout.reconfigure(encoding='utf-8', errors='replace')
sys.stderr.reconfigure(encoding='utf-8', errors='replace')
label, deadline, command = sys.argv[1], int(sys.argv[2]), sys.argv[3:]
root = pathlib.Path(__file__).resolve().parents[3] / '.tmp'
root.mkdir(exist_ok=True)
log = root / (label + '.log')
start = time.monotonic()
print(f'[0.0s] {label} starting; log={log}', flush=True)

def stop_owned(child):
    if child.poll() is not None:
        return
    if os.name == 'nt':
        subprocess.run(['taskkill', '/PID', str(child.pid), '/T', '/F'], capture_output=True, timeout=10)
    else:
        child.kill()
    child.wait(timeout=10)

with log.open('w', encoding='utf-8') as output:
    child = subprocess.Popen(command, stdout=output, stderr=subprocess.STDOUT)
    (root / (label + '.pid')).write_text(str(child.pid))
    growth, size, progress = start, 0, start + 30
    try:
        while child.poll() is None:
            now, next_size = time.monotonic(), log.stat().st_size
            if next_size != size:
                growth, size = now, next_size
            if now - start > deadline or now - growth > 120:
                stop_owned(child)
                print(f'STALE: {label}; elapsed={now-start:.1f}s', flush=True)
                print(log.read_text(encoding='utf-8', errors='replace')[-6000:])
                sys.exit(2)
            if now >= progress:
                print(f'[{now-start:.1f}s] {label} bytes={size}\n' + log.read_text(encoding='utf-8', errors='replace')[-1800:], flush=True)
                progress = now + 30
            time.sleep(.25)
    finally:
        stop_owned(child)
print(log.read_text(encoding='utf-8', errors='replace')[-9000:])
print(f'[{time.monotonic()-start:.1f}s] {label} exit={child.returncode}', flush=True)
sys.exit(child.returncode)
