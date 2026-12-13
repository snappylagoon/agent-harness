"""Remove only the driver-owned synthetic profile directories after the bounded restart proof."""
import pathlib,sys,shutil,time
root=pathlib.Path(sys.argv[1]).resolve();scratch=pathlib.Path(__file__).resolve().parents[3]/'.tmp'
assert root.parent==scratch.resolve() and root.name.startswith('browser-gate-run-product-profile-')
assert (root/'profile-fixture-owned.json').read_text(encoding='utf-8').strip()=='task_0e29ab6f6131'
for name in ['shell','browser-profiles']:
 path=root/name;assert path.resolve().is_relative_to(root)
 end=time.monotonic()+8
 while path.exists():
  try:shutil.rmtree(path)
  except OSError:
   if time.monotonic()>end:raise RuntimeError('STALE: owned G3 profile cleanup '+str(path))
   time.sleep(.25)
print('G3 owned profile cleanup complete',flush=True)
