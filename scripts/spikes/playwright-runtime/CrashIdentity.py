"""Read only the task-owned pinned browser's PE identity; no dump or host memory."""
import hashlib
import json
import pathlib
import struct
import sys
import time
import urllib.error
import urllib.request
import uuid

root = pathlib.Path(__file__).resolve().parents[3]
binary = root / '.tmp/playwright-runtime-fixture/browsers/chromium_headless_shell-1259/chrome-headless-shell-win64/chrome-headless-shell.exe'
digest = hashlib.sha256()
with binary.open('rb') as image:
    for chunk in iter(lambda: image.read(1024 * 1024), b''):
        digest.update(chunk)
    length = image.tell()

    def read_at(offset, size):
        if offset < 0 or size < 0 or size > 65536 or offset + size > length:
            raise ValueError('PE bounds exceeded')
        image.seek(offset)
        return image.read(size)

    pe_offset, = struct.unpack('<I', read_at(0x3c, 4))
    header = read_at(pe_offset, 24)
    if header[:4] != b'PE\0\0':
        raise ValueError('PE signature missing')
    section_count, = struct.unpack_from('<H', header, 6)
    optional_size, = struct.unpack_from('<H', header, 20)
    if section_count > 64:
        raise ValueError('PE section cap')
    optional = read_at(pe_offset + 24, optional_size)
    if struct.unpack_from('<H', optional)[0] != 0x20b:
        raise ValueError('Expected x64 PE32+')
    debug_rva, debug_size = struct.unpack_from('<II', optional, 112 + 6 * 8)
    sections = read_at(pe_offset + 24 + optional_size, section_count * 40)
    debug_offset = None
    for index in range(section_count):
        virtual_size, virtual_address, raw_size, raw_offset = struct.unpack_from('<IIII', sections, index * 40 + 8)
        if virtual_address <= debug_rva < virtual_address + max(virtual_size, raw_size):
            debug_offset = raw_offset + debug_rva - virtual_address
    if debug_offset is None or debug_size > 64 * 28:
        raise ValueError('PE debug directory missing or oversized')
    result = {'binary': binary.name, 'sha256': digest.hexdigest(), 'bytes': length}
    for index in range(debug_size // 28):
        entry = read_at(debug_offset + index * 28, 28)
        kind, data_size, _, data_offset = struct.unpack_from('<IIII', entry, 12)
        if kind != 2:
            continue
        data = read_at(data_offset, data_size)
        if data[:4] != b'RSDS':
            continue
        age, = struct.unpack_from('<I', data, 20)
        result['pdb'] = data[24:].split(b'\0')[0].decode('utf8').replace('\\', '/').split('/')[-1]
        result['pdb_guid'] = str(uuid.UUID(bytes_le=data[4:20]))
        result['pdb_age'] = age
    print(json.dumps(result, indent=2))

if '--check-symbols' in sys.argv:
    # Explicit public HEAD requests only; never download or auto-run debugger tools.
    symbol_id = result['pdb_guid'].replace('-', '').upper() + str(result['pdb_age'])
    prefix = 'https://chromium-browser-symsrv.commondatastorage.googleapis.com/' + result['pdb'] + '/' + symbol_id + '/'
    start = time.monotonic()
    for leaf in [result['pdb'], result['pdb'][:-1] + '_', 'file.ptr']:
        print(f'[{time.monotonic()-start:.1f}s] public symbol HEAD: {leaf}', flush=True)
        try:
            with urllib.request.urlopen(urllib.request.Request(prefix + leaf, method='HEAD'), timeout=10) as response:
                print('status=' + str(response.status) + '; bytes=' + str(response.headers.get('Content-Length')), flush=True)
        except urllib.error.HTTPError as error:
            print('status=' + str(error.code), flush=True)
