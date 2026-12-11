# -*- mode: python ; coding: utf-8 -*-
from pathlib import Path
import sys
from PyInstaller.utils.hooks import collect_all, collect_submodules

ROOT = Path(SPECPATH).resolve().parents[1]
SRC = ROOT / 'src'
IS_WINDOWS = sys.platform == 'win32'

datas = []
# Cada plataforma empacota apenas o par de binário/checksum que usa.
asset_pairs = (('usque.exe', 'usque.sha256'),) if IS_WINDOWS else (('usque', 'usque-linux.sha256'),)
for binary_name, checksum_name in asset_pairs:
    for asset_name in (binary_name, checksum_name):
        asset_path = ROOT / 'assets' / asset_name
        if asset_path.is_file():
            datas.append((str(asset_path), 'assets'))
provider_defaults = SRC / 'kore_providers_defaults.json'
if provider_defaults.is_file():
    datas.append((str(provider_defaults), '.'))
binaries = []
hiddenimports = [p.stem for p in sorted(SRC.glob('*.py'))]

# Non-Python runtime assets used by kore_asar._loader_tag (single loader source
# shared with the Electron shim).
loader_asset = SRC / 'kore_loader.js'
if loader_asset.is_file():
    datas.append((str(loader_asset), '.'))

for pkg in ('curl_cffi',):
    try:
        d, b, h = collect_all(pkg)
        datas += d
        binaries += b
        hiddenimports += h
    except Exception:
        try:
            hiddenimports += collect_submodules(pkg)
        except Exception:
            pass

a = Analysis(
    [str(SRC / 'kore_setup.py')],
    pathex=[str(SRC)],
    binaries=binaries,
    datas=datas,
    hiddenimports=sorted(set(hiddenimports)),
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=['pytest', 'unittest', 'webview', 'pythonnet', 'clr_loader', 'numpy', 'pandas', 'tkinter', '_tkinter', 'readline'],
    noarchive=False,
)

if not IS_WINDOWS:
    # Host shells (bash wrappers) must never resolve these from the bundle: the
    # copy comes from the build machine's distro and breaks on others.
    _host_only = ('libreadline.', 'libhistory.', 'libncurses', 'libtinfo.')
    a.binaries = [b for b in a.binaries if not Path(b[0]).name.startswith(_host_only)]

pyz = PYZ(a.pure)

exe_kwargs = dict(
    name='KoreSetup',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    exclude_binaries=True,
)
if IS_WINDOWS:
    # onefile GUI exe with version resource + icon
    exe_kwargs = dict(
        name='KoreSetup',
        debug=False,
        bootloader_ignore_signals=False,
        strip=False,
        upx=False,
        console=False,
        uac_admin=False,
        icon=str(ROOT / 'assets/branding/app.ico'),
        version=str(ROOT / 'packaging/windows/version_info.txt'),
    )

exe_args = (pyz, a.scripts, a.binaries, a.datas, []) if IS_WINDOWS else (pyz, a.scripts)
exe = EXE(*exe_args, **exe_kwargs)
if not IS_WINDOWS:
    coll = COLLECT(exe, a.binaries, a.datas, strip=False, upx=False, name='KoreSetup')
