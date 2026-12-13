"""Select only a synthetic task file in a native fixture-owned common dialog; never use clipboard."""
import argparse, ctypes as c, ctypes.wintypes as w, json, pathlib, sys, time
sys.stdout.reconfigure(encoding='utf-8',errors='replace')
p=argparse.ArgumentParser();p.add_argument('mode',choices=['save','open']);p.add_argument('root');p.add_argument('file');p.add_argument('--after');args=p.parse_args()
root=pathlib.Path(args.root).resolve(); scratch=pathlib.Path(__file__).resolve().parents[3]/'.tmp';target=pathlib.Path(args.file).resolve()
assert root.parent==scratch.resolve() and root.name.startswith('browser-gate-run-product-profile-')
assert target.parent==root and (root/'profile-fixture-owned.json').read_text().strip()=='task_0e29ab6f6131'
user=c.WinDLL('user32',use_last_error=True);kernel=c.WinDLL('kernel32',use_last_error=True)
user.GetWindowThreadProcessId.argtypes=[w.HWND,c.POINTER(w.DWORD)];user.GetWindowThreadProcessId.restype=w.DWORD
user.GetClassNameW.argtypes=[w.HWND,w.LPWSTR,c.c_int];user.GetWindowTextW.argtypes=[w.HWND,w.LPWSTR,c.c_int]
user.SendMessageW.argtypes=[w.HWND,w.UINT,w.WPARAM,w.LPARAM];user.SendMessageW.restype=c.c_ssize_t
user.GetDlgItem.argtypes=[w.HWND,c.c_int];user.GetDlgItem.restype=w.HWND
callback=c.WINFUNCTYPE(w.BOOL,w.HWND,w.LPARAM)
user.EnumWindows.argtypes=[callback,w.LPARAM];user.EnumChildWindows.argtypes=[w.HWND,callback,w.LPARAM]
user.IsWindowVisible.argtypes=[w.HWND];user.IsWindowVisible.restype=w.BOOL
class Entry(c.Structure):
 _fields_=[('size',w.DWORD),('usage',w.DWORD),('pid',w.DWORD),('heap',c.c_size_t),('module',w.DWORD),('threads',w.DWORD),('parent',w.DWORD),('priority',c.c_long),('flags',w.DWORD),('exe',w.WCHAR*260)]
kernel.CreateToolhelp32Snapshot.argtypes=[w.DWORD,w.DWORD];kernel.CreateToolhelp32Snapshot.restype=w.HANDLE
kernel.Process32FirstW.argtypes=[w.HANDLE,c.POINTER(Entry)];kernel.Process32NextW.argtypes=[w.HANDLE,c.POINTER(Entry)];kernel.CloseHandle.argtypes=[w.HANDLE]
def owned_pids(host):
 snapshot=kernel.CreateToolhelp32Snapshot(2,0);rows=[];entry=Entry();entry.size=c.sizeof(entry)
 try:
  found=kernel.Process32FirstW(snapshot,c.byref(entry))
  while found:rows.append((entry.pid,entry.parent));found=kernel.Process32NextW(snapshot,c.byref(entry))
 finally:kernel.CloseHandle(snapshot)
 owned={host}
 for _ in range(10):
  next_owned=owned|{pid for pid,parent in rows if parent in owned}
  if next_owned==owned:break
  owned=next_owned
 return owned
start=time.monotonic();deadline=start+65;progress=start
while time.monotonic()<deadline:
 if time.monotonic()>=progress:print(f'[{time.monotonic()-start:.1f}s] waiting for owned native {args.mode} dialog',flush=True);progress=time.monotonic()+15
 pid_file=root/'native-host.pid'
 if not pid_file.exists():time.sleep(.1);continue
 if args.after and args.after not in (root/'native.log').read_text(errors='replace'):time.sleep(.1);continue
 if args.mode=='open' and 'G4 save dialog restores native allocation' not in (root/'native.log').read_text(errors='replace'):time.sleep(.1);continue
 owned=owned_pids(int(pid_file.read_text()));dialogs=[]
 @callback
 def enum(hwnd,_):
  pid=w.DWORD();user.GetWindowThreadProcessId(hwnd,c.byref(pid))
  if pid.value not in owned:return True
  kind=c.create_unicode_buffer(256);user.GetClassNameW(hwnd,kind,len(kind))
  if kind.value!='#32770' or not user.IsWindowVisible(hwnd):return True
  title=c.create_unicode_buffer(256);user.GetWindowTextW(hwnd,title,len(title))
  if (args.mode=='save' and title.value=='Save browser download') or (args.mode=='open' and title.value=='Open'):dialogs.append((hwnd,pid.value,title.value))
  return True
 user.EnumWindows(enum,0)
 if not dialogs:time.sleep(.1);continue
 hwnd,pid,title=dialogs[0];edits=[]
 @callback
 def child(control,_):
  kind=c.create_unicode_buffer(256);user.GetClassNameW(control,kind,len(kind))
  if kind.value=='Edit':edits.append(control)
  return True
 user.EnumChildWindows(hwnd,child,0)
 # Modern common dialogs use the file-name Edit within control1148; use it, never search/user text.
 filename=user.GetDlgItem(hwnd,1148)
 if filename:
  preferred=[]
  @callback
  def filename_child(control,_):
   kind=c.create_unicode_buffer(256);user.GetClassNameW(control,kind,len(kind))
   if kind.value=='Edit':preferred.append(control)
   return True
  user.EnumChildWindows(filename,filename_child,0)
  edits=preferred or edits
 if len(edits)!=1:time.sleep(.1);continue
 value=c.create_unicode_buffer(str(target));user.SendMessageW(edits[0],0x000c,0,c.cast(value,c.c_void_p).value)
 user.SendMessageW(hwnd,0x0111,1,0)
 suffix='-cancelled' if target.name=='cancelled.txt' else ''
 (root/f'dialog-{args.mode}{suffix}.json').write_text(json.dumps({'pid':pid,'title':title,'file':target.name,'elapsed':time.monotonic()-start}))
 print(f'[{time.monotonic()-start:.1f}s] selected synthetic task file in owned {title}',flush=True);sys.exit(0)
print('STALE: owned native dialog did not appear; no other window touched',flush=True);sys.exit(2)
