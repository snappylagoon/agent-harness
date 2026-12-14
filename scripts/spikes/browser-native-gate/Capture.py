import ctypes,struct,zlib,pathlib
from ctypes import wintypes

def capture(pid,path):
 user=ctypes.WinDLL('user32');gdi=ctypes.WinDLL('gdi32')
 user.SetProcessDpiAwarenessContext.argtypes=[ctypes.c_void_p];user.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
 user.FindWindowW.argtypes=[wintypes.LPCWSTR,wintypes.LPCWSTR];user.FindWindowW.restype=wintypes.HWND
 handle=user.FindWindowW(None,'Browser native gate — isolated fixture') or user.FindWindowW(None,'Browser native dock - owned fixture') or user.FindWindowW(None,'Owned product browser controller fixture')
 actual=wintypes.DWORD();user.GetWindowThreadProcessId(handle,ctypes.byref(actual))
 if not handle or actual.value!=pid:return False
 rect=wintypes.RECT();user.GetWindowRect(handle,ctypes.byref(rect));width=rect.right-rect.left;height=rect.bottom-rect.top
 user.GetWindowDC.argtypes=[wintypes.HWND];user.GetWindowDC.restype=wintypes.HDC
 gdi.CreateCompatibleDC.argtypes=[wintypes.HDC];gdi.CreateCompatibleDC.restype=wintypes.HDC
 gdi.CreateCompatibleBitmap.argtypes=[wintypes.HDC,ctypes.c_int,ctypes.c_int];gdi.CreateCompatibleBitmap.restype=wintypes.HBITMAP
 gdi.SelectObject.argtypes=[wintypes.HDC,wintypes.HGDIOBJ];gdi.SelectObject.restype=wintypes.HGDIOBJ
 user.PrintWindow.argtypes=[wintypes.HWND,wintypes.HDC,wintypes.UINT]
 gdi.GetDIBits.argtypes=[wintypes.HDC,wintypes.HBITMAP,wintypes.UINT,wintypes.UINT,ctypes.c_void_p,ctypes.c_void_p,wintypes.UINT]
 gdi.DeleteObject.argtypes=[wintypes.HGDIOBJ];gdi.DeleteDC.argtypes=[wintypes.HDC];user.ReleaseDC.argtypes=[wintypes.HWND,wintypes.HDC]
 dc=user.GetWindowDC(handle);memory=gdi.CreateCompatibleDC(dc);bitmap=gdi.CreateCompatibleBitmap(dc,width,height);old=gdi.SelectObject(memory,bitmap)
 try:
  if not user.PrintWindow(handle,memory,2):return False
  header=struct.pack('<IiiHHIIiiII',40,width,-height,1,32,0,width*height*4,0,0,0,0)
  info=ctypes.create_string_buffer(header+b'\0'*16);pixels=ctypes.create_string_buffer(width*height*4)
  if not gdi.GetDIBits(memory,bitmap,0,height,pixels,info,0):return False
  bgra=pixels.raw;rgba=bytearray(len(bgra));rgba[0::4]=bgra[2::4];rgba[1::4]=bgra[1::4];rgba[2::4]=bgra[0::4];rgba[3::4]=b'\xff'*(width*height)
  raw=b''.join(b'\0'+rgba[y*width*4:(y+1)*width*4] for y in range(height))
  def chunk(kind,data):return struct.pack('>I',len(data))+kind+data+struct.pack('>I',zlib.crc32(kind+data)&0xffffffff)
  png=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',width,height,8,6,0,0,0))+chunk(b'IDAT',zlib.compress(raw))+chunk(b'IEND',b'')
  pathlib.Path(path).write_bytes(png);print(f'Native owned HWND capture {width}x{height}: {path}',flush=True);return True
 finally:
  gdi.SelectObject(memory,old);gdi.DeleteObject(bitmap);gdi.DeleteDC(memory);user.ReleaseDC(handle,dc)
