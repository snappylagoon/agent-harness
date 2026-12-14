"""Bound the read-only Windows capability inspection; does not launch a backend."""
import pathlib
import subprocess

script = pathlib.Path(__file__).with_suffix('.ps1')
try:
    result = subprocess.run(['powershell', '-NoProfile', '-NonInteractive', '-File', str(script)], timeout=20, capture_output=True, text=True)
    print(result.stdout, end='', flush=True)
    if result.returncode:
        raise RuntimeError(result.stderr[:4096])
except subprocess.TimeoutExpired as error:
    raise TimeoutError('STALE: read-only capability inspection exceeded 20 seconds; exact child killed/waited by subprocess') from error
