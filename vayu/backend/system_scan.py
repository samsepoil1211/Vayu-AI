import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
from typing import Any, Callable, Dict, List, Optional
import urllib.request

import psutil

from security import MODELS_DIR, load_app_config, sha256_file

VAD_MODEL_FILE = MODELS_DIR / "silero_vad.onnx"


def check_windows_supported() -> tuple[bool, str]:
    if sys.platform != "win32":
        return True, f"{platform.system()} {platform.release()}"
    ver = sys.getwindowsversion()
    if ver.major < 10:
        return (
            False,
            f"Vayu requires Windows 10 or newer (detected Windows {ver.major}.{ver.minor}). Please upgrade to continue.",
        )
    return True, f"Windows {ver.major} (build {ver.build})"


def detect_claude_cli() -> Optional[str]:
    found = shutil.which("claude")
    return str(found) if found else None


def _list_gpus() -> List[str]:
    gpus: List[str] = []
    if sys.platform == "win32":
        try:
            out = subprocess.check_output(
                [
                    "powershell",
                    "-NoProfile",
                    "-Command",
                    "Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name",
                ],
                text=True,
                timeout=6,
                creationflags=0x08000000,
            )
            gpus = [line.strip() for line in out.splitlines() if line.strip()]
        except Exception:
            try:
                out = subprocess.check_output(
                    ["wmic", "path", "win32_VideoController", "get", "name"],
                    text=True,
                    timeout=5,
                    creationflags=0x08000000,
                )
                gpus = [
                    line.strip()
                    for line in out.splitlines()
                    if line.strip() and line.strip().lower() != "name"
                ]
            except Exception:
                pass
    return gpus


def _get_cpu_name() -> str:
    if sys.platform == "win32":
        try:
            import winreg

            with winreg.OpenKey(
                winreg.HKEY_LOCAL_MACHINE,
                r"HARDWARE\DESCRIPTION\System\CentralProcessor\0",
            ) as key:
                val, _ = winreg.QueryValueEx(key, "ProcessorNameString")
                if val:
                    return str(val).strip()
        except Exception:
            pass
    return platform.processor() or platform.machine()


def scan_installed_apps(limit: int = 250) -> List[Dict[str, str]]:
    if sys.platform != "win32":
        return []
    import winreg

    roots = [
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
        (winreg.HKEY_CURRENT_USER, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
    ]
    seen = set()
    apps: List[Dict[str, str]] = []
    for hive, subkey in roots:
        try:
            with winreg.OpenKey(hive, subkey) as key:
                count = winreg.QueryInfoKey(key)[0]
                for i in range(count):
                    try:
                        name_key = winreg.EnumKey(key, i)
                        with winreg.OpenKey(key, name_key) as app_key:
                            display_name, _ = winreg.QueryValueEx(app_key, "DisplayName")
                            display_name = str(display_name).strip()
                            if not display_name or display_name.lower() in seen:
                                continue
                            seen.add(display_name.lower())
                            version = ""
                            publisher = ""
                            try:
                                version = str(winreg.QueryValueEx(app_key, "DisplayVersion")[0])
                            except OSError:
                                pass
                            try:
                                publisher = str(winreg.QueryValueEx(app_key, "Publisher")[0])
                            except OSError:
                                pass
                            apps.append(
                                {"name": display_name, "version": version, "publisher": publisher}
                            )
                            if len(apps) >= limit:
                                return sorted(apps, key=lambda a: a["name"].lower())
                    except OSError:
                        continue
        except OSError:
            continue
    return sorted(apps, key=lambda a: a["name"].lower())


def _list_folder_names(folder: Path, limit: int = 60) -> List[str]:
    if not folder.exists():
        return []
    try:
        items = sorted(folder.iterdir(), key=lambda p: p.name.lower())
        return [p.name + ("/" if p.is_dir() else "") for p in items[:limit]]
    except OSError:
        return []


def compute_canvas_budget(ram_total_gb: float, logical_cores: int, gpus: List[str]) -> Dict[str, Any]:
    cfg = load_app_config().get("canvas", {})
    weak_ram = float(cfg.get("weak_ram_gb", 8))
    weak_cores = int(cfg.get("weak_cores", 4))
    budgets = cfg.get("budgets", {"low": 90, "balanced": 180, "high": 280})
    has_gpu = bool(gpus)
    if ram_total_gb <= weak_ram or logical_cores <= weak_cores or not has_gpu:
        tier = "low"
    elif ram_total_gb >= 16 and logical_cores >= 8 and has_gpu:
        tier = "high"
    else:
        tier = "balanced"
    return {
        "tier": tier,
        "particle_budget": int(budgets.get(tier, 180)),
        "target_fps": int(cfg.get("target_fps", 60)),
        "min_fps_before_step_down": int(cfg.get("min_fps_before_step_down", 45)),
    }


def run_system_scan(progress_cb: Optional[Callable[[int, str], None]] = None) -> Dict[str, Any]:
    def emit(pct: int, label: str) -> None:
        if progress_cb:
            progress_cb(pct, label)

    emit(15, "Scanning CPU and memory…")
    mem = psutil.virtual_memory()
    cpu_name = _get_cpu_name()
    phys_cores = psutil.cpu_count(logical=False) or 0
    log_cores = psutil.cpu_count(logical=True) or 0
    cpu_pct = psutil.cpu_percent(interval=0.15)
    ram_total_gb = round(mem.total / (1024**3), 2)

    emit(35, "Detecting GPU and storage…")
    gpus = _list_gpus()
    disks = []
    for part in psutil.disk_partitions(all=False):
        try:
            usage = psutil.disk_usage(part.mountpoint)
            disks.append(
                {
                    "device": part.device,
                    "mount": part.mountpoint,
                    "fs": part.fstype,
                    "total_gb": round(usage.total / (1024**3), 1),
                    "used_gb": round(usage.used / (1024**3), 1),
                    "free_gb": round(usage.free / (1024**3), 1),
                    "percent": usage.percent,
                }
            )
        except OSError:
            continue

    emit(65, "Reading installed apps from Registry…")
    installed_apps = scan_installed_apps()

    emit(85, "Inspecting Desktop & Downloads…")
    home = Path.home()
    downloads_items = _list_folder_names(home / "Downloads")
    desktop_items = _list_folder_names(home / "Desktop")
    claude_path = detect_claude_cli()
    canvas_budget = compute_canvas_budget(ram_total_gb, log_cores, gpus)

    emit(100, "PC scan complete.")
    return {
        "os": f"{platform.system()} {platform.release()} ({platform.version()})",
        "cpu": cpu_name,
        "physical_cores": phys_cores,
        "logical_cores": log_cores,
        "cpu_percent": cpu_pct,
        "ram_total_gb": ram_total_gb,
        "ram_used_gb": round(mem.used / (1024**3), 2),
        "ram_percent": mem.percent,
        "gpus": gpus,
        "disks": disks,
        "installed_apps": installed_apps,
        "downloads_items": downloads_items,
        "desktop_items": desktop_items,
        "claude_cli_found": bool(claude_path),
        "claude_cli_path": claude_path or "",
        "canvas_budget": canvas_budget,
    }


def is_vad_ready() -> bool:
    return VAD_MODEL_FILE.exists() and VAD_MODEL_FILE.stat().st_size > 100_000


def download_vad_model(url: str, progress_cb: Callable[[int, str, bool, str], None]) -> bool:
    if is_vad_ready():
        progress_cb(100, "Voice activity model already ready.", True, "")
        return True
    if not url.startswith("https://"):
        progress_cb(0, "Invalid model URL.", True, "HTTPS required")
        return False

    tmp = VAD_MODEL_FILE.with_suffix(".part")
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "VayuDesktop/1.0"})
        with urllib.request.urlopen(req, timeout=30) as resp:
            total = int(resp.headers.get("Content-Length") or 0)
            downloaded = 0
            with tmp.open("wb") as out:
                while True:
                    chunk = resp.read(65536)
                    if not chunk:
                        break
                    out.write(chunk)
                    downloaded += len(chunk)
                    pct = int((downloaded / total) * 100) if total else min(95, downloaded // 25000)
                    progress_cb(pct, f"Downloading voice model… {downloaded // 1024} KB", False, "")
        tmp.replace(VAD_MODEL_FILE)
        digest = sha256_file(VAD_MODEL_FILE)[:12]
        progress_cb(100, f"Voice model ready (sha256:{digest})", True, "")
        return True
    except Exception as exc:
        if tmp.exists():
            tmp.unlink(missing_ok=True)
        progress_cb(0, "Model download failed.", True, str(exc))
        return False
