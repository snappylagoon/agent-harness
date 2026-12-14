"""Read-only availability check; no sandbox policy or OS configuration changes."""
import ctypes
import json
import pathlib
import sys

DEST = pathlib.Path(__file__).resolve().parents[3] / '.tmp/playwright-native-options-c83614b4fe0c'


def main():
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.LoadLibraryExW.argtypes = [ctypes.c_wchar_p, ctypes.c_void_p, ctypes.c_uint]
    kernel.LoadLibraryExW.restype = ctypes.c_void_p
    kernel.GetProcAddress.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
    kernel.GetProcAddress.restype = ctypes.c_void_p
    kernel.FreeLibrary.argtypes = [ctypes.c_void_p]
    module = kernel.LoadLibraryExW('processmodel.dll', None, 0x800)  # System32 only
    load_error = ctypes.get_last_error()
    try:
        version = sys.getwindowsversion()
        result = {
            'os_build': version.build,
            'dll': 'processmodel.dll',
            'loaded': bool(module),
            'load_error': load_error,
            'experimental_create_process_in_sandbox': bool(kernel.GetProcAddress(module, b'Experimental_CreateProcessInSandbox')) if module else False,
            'experimental_create_process_as_user_in_sandbox': bool(kernel.GetProcAddress(module, b'Experimental_CreateProcessAsUserInSandbox')) if module else False,
            'launched_process': False,
        }
    finally:
        if module:
            assert kernel.FreeLibrary(module)
    DEST.mkdir(parents=True, exist_ok=True)
    (DEST / 'environment-receipt.json').write_text(json.dumps(result, indent=2))
    print(json.dumps(result))


if __name__ == '__main__':
    main()
