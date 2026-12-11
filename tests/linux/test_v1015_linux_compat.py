"""Regressões de compatibilidade da camada v1.0.15 integrada no fork multiplataforma."""
from __future__ import annotations

from pathlib import Path
import sys

import pytest

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

import kore_network
import model_fallback
import ouc_common
import tor_manager
import warp_embedded


def test_is_our_proxy_owner_recognizes_store_binary() -> None:
    """No Nix o executável fica no store, fora de KORE_DIR (dados XDG)."""
    owner = {
        "pid": 4242,
        "exe": "/nix/store/abc123-kore-1.0.15/bin/kore",
        "name": "kore",
        "cmdline": "/nix/store/abc123-kore-1.0.15/bin/kore --worker keeper",
    }
    assert kore_network._is_our_proxy_owner(owner) is True

    foreign = dict(owner, exe="/usr/bin/outro-app", name="outro-app", cmdline="outro-app")
    assert kore_network._is_our_proxy_owner(foreign) is False


def test_find_geoip_files_reads_system_dirs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "geoip").write_bytes(b"v4")
    (tmp_path / "geoip6").write_bytes(b"v6")
    monkeypatch.setattr(tor_manager, "_GEOIP_SYSTEM_DIRS", (tmp_path,))
    monkeypatch.setattr(tor_manager, "TOR_DIR", tmp_path / "portable")
    monkeypatch.setattr(tor_manager, "find_tor_exe", lambda: "")

    geo4, geo6 = tor_manager._find_geoip_files()

    assert geo4 == tmp_path / "geoip"
    assert geo6 == tmp_path / "geoip6"


def test_is_our_relay_owner_recognizes_nix_daemon() -> None:
    """O relay :41992 deve reconhecer o wrapper kore-daemon do perfil Nix."""
    owner = {
        "pid": 9999,
        "exe": "/nix/store/abc123-kore-1.0.15/bin/kore-daemon",
        "name": "kore-daemon",
        "cmdline": "/nix/store/abc123-kore-1.0.15/bin/kore-daemon --daemon",
    }
    assert warp_embedded._is_our_relay_owner(owner) is True


def test_rotate_lock_ctx_serializes_on_posix() -> None:
    with ouc_common.rotate_lock_ctx(timeout=0.5) as first:
        assert first is False
        with ouc_common.rotate_lock_ctx(timeout=0.5) as second:
            assert second is True


def test_model_fallback_includes_xdg_data_drafts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path))
    monkeypatch.setattr(Path, "home", staticmethod(lambda: tmp_path))

    paths = model_fallback._draft_db_paths()

    assert tmp_path / "opencode" / "drafts.sqlite" in paths


def test_restore_host_library_path_drops_bundle_dir(monkeypatch, tmp_path) -> None:
    import kore_common

    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "_MEIPASS", str(tmp_path), raising=False)
    env = {"LD_LIBRARY_PATH": f"{tmp_path}:/usr/lib", "LD_LIBRARY_PATH_ORIG": "/usr/lib"}
    assert kore_common.restore_host_library_path(env) is True
    assert env == {"LD_LIBRARY_PATH": "/usr/lib"}
    env = {"LD_LIBRARY_PATH": str(tmp_path)}
    assert kore_common.restore_host_library_path(env) is True
    assert env == {}
    env = {"LD_LIBRARY_PATH": f"/opt/x:{tmp_path}"}
    kore_common.restore_host_library_path(env)
    assert env == {"LD_LIBRARY_PATH": "/opt/x"}
