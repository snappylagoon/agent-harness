"""Explicit isolated MXC proof install; no lifecycle scripts or repository dependency edits."""
import base64
import hashlib
import importlib.util
import io
import json
import pathlib
import subprocess
import sys
import tarfile
import urllib.request

root = pathlib.Path(__file__).resolve().parents[3]
sys.dont_write_bytecode = True
destination = root / '.tmp/playwright-native-startup-339414578e92/sdk'
spec = importlib.util.spec_from_file_location('playwright_proof_bootstrap', pathlib.Path(__file__).with_name('Bootstrap.py'))
bootstrap = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bootstrap)
packages = {
    '@microsoft/mxc-sdk': ('1.2.0', 'sha512-8WxW0V+vEEMhINVF5/qxKqIwSPk97QoqMRYHiFfTDp5MiFG1RUVPufFpik1elGchxxZQpYKe+8gqz2l8ZDTdAg=='),
    'koffi': ('3.2.1', 'sha512-0qE3lZ8jllRqPN4Ob6Ajl7c2bJSJDhQWuKLGP5hIEpHLllJWv1ydHFMhHmHc5p/W9GticKVDbYzZd7TBoQ4CZg=='),
    '@koromix/koffi-win32-x64': ('3.2.1', 'sha512-ZmZNiBO6bkOSh3QNzgfvb1cMY0yMobn6ZQrSMqbAce21qyYL8niIbyipz9N/PIRDciGhsV0wUxnZsxIO+yWsHQ=='),
    'semver': ('7.7.4', 'sha512-vFKC2IEtQnVhpT78h1Yp8wzwrf8CM+MzKMHGJZfBtzhZNycRFnXsHk6E5TxIkkMsgNS7mdX3AGB7x2QM2di4lA=='),
}
if destination.exists():
    raise ValueError('MXC proof root already exists; inspect the exact owned root before replacing')
destination.mkdir(parents=True)
(destination / 'package.json').write_text('{"private":true,"type":"module"}')
receipts = []
for name, (version, pinned_integrity) in packages.items():
    bootstrap.progress('resolve exact synthetic package ' + name + '@' + version)
    with urllib.request.urlopen(f'https://registry.npmjs.org/{name}/{version}', timeout=15) as response:
        metadata = json.load(response)
    integrity = metadata['dist']['integrity']
    if integrity != pinned_integrity or metadata['dist']['unpackedSize'] > 200 * 1024 * 1024:
        raise ValueError('unsupported digest or extraction ceiling')
    content = bootstrap.fetch(metadata['dist']['tarball'], 'sha512', base64.b64decode(integrity[7:]))
    package_root = destination / 'node_modules' / name
    package_root.mkdir(parents=True)
    with tarfile.open(fileobj=io.BytesIO(content), mode='r:gz') as archive:
        members = archive.getmembers()
        if len(members) > 10000 or sum(item.size for item in members) > 200 * 1024 * 1024:
            raise ValueError('MXC proof extraction ceiling')
        for item in members:
            parts = pathlib.PurePosixPath(item.name).parts
            if not parts or parts[0] != 'package' or '..' in parts or '\\' in item.name or ':' in item.name:
                raise ValueError('unsafe package archive path')
            target = package_root.joinpath(*parts[1:])
            if item.isdir():
                target.mkdir(parents=True, exist_ok=True)
            elif item.isfile():
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(archive.extractfile(item).read())
            else:
                raise ValueError('package special member rejected')
    if json.loads((package_root / 'package.json').read_text())['version'] != version:
        raise ValueError('extracted package version mismatch')
    receipts.append({'name': name, 'version': version, 'integrity': integrity, 'git_head': metadata.get('gitHead'), 'archive_sha256': hashlib.sha256(content).hexdigest()})
    bootstrap.progress('verified/extracted ' + name + '; no lifecycle scripts executed')
(destination / 'package-receipts.json').write_text(json.dumps(receipts, indent=2))
native = destination / 'node_modules/@microsoft/mxc-sdk/bin/x64/mxc_ffi.dll'
if hashlib.sha256(native.read_bytes()).hexdigest() != '35f0f151b90c53b5a64bf250c7449b6691bcb3c77ccf879fba828f2a9aae65c8':
    raise ValueError('pinned native DLL mismatch')
# A hash is separate from Windows publisher trust; both must hold for this probe.
signature = subprocess.check_output(['powershell', '-NoProfile', '-Command', "$s = Get-AuthenticodeSignature -LiteralPath '" + str(native).replace("'", "''") + "'; if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notlike 'CN=Microsoft Corporation,*') { exit 1 }; 'Microsoft signature valid'"], timeout=15, text=True)
bootstrap.progress(signature.strip())
bootstrap.progress('MXC proof packages prepared; no sandbox or untrusted process has been launched')
