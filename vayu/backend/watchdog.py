"""Self-awareness, app crash/hang monitor, recovery history, and live capability snapshot."""

import ctypes
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from typing import Any, Dict, List, Optional

import psutil

from security import DATA_DIR

HISTORY_PATH = DATA_DIR / "logs" / "app-health.json"
HISTORY_PATH.parent.mkdir(parents=True, exist_ok=True)


def _load_history() -> Dict[str, List[Dict[str, Any]]]:
    if not HISTORY_PATH.exists():
        return {}
    try:
        raw = json.loads(HISTORY_PATH.read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) else {}
    except Exception:
        return {}


def _save_history(hist: Dict[str, List[Dict[str, Any]]]) -> None:
    try:
        HISTORY_PATH.write_text(json.dumps(hist, indent=2), encoding="utf-8")
    except Exception:
        pass


def record_app_issue(app_name: str, reason: str, recovered: bool) -> None:
    key = app_name.lower().strip()
    if not key:
        return
    hist = _load_history()
    entries = hist.get(key, [])
    entries.append({
        "ts": time.strftime("%Y-%m-%d %H:%M"),
        "reason": str(reason)[:160],
        "recovered": bool(recovered),
    })
    hist[key] = entries[-15:]
    _save_history(hist)


def get_app_last_issue(app_name: str) -> Optional[Dict[str, Any]]:
    entries = _load_history().get(app_name.lower().strip(), [])
    return entries[-1] if entries else None


def is_window_hung(title_query: str) -> bool:
    """Checks Win32 IsHungAppWindow on matching visible top-level windows."""
    if sys.platform != "win32":
        return False
    user32 = ctypes.windll.user32
    found_hung = False
    q = title_query.lower().strip()

    @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
    def enum_cb(hwnd, _lp):
        nonlocal found_hung
        if user32.IsWindowVisible(hwnd):
            length = user32.GetWindowTextLengthW(hwnd)
            if length > 0:
                buf = ctypes.create_unicode_buffer(length + 1)
                user32.GetWindowTextW(hwnd, buf, length + 1)
                if q in buf.value.lower():
                    if user32.IsHungAppWindow(hwnd):
                        found_hung = True
                        return False
        return True

    user32.EnumWindows(enum_cb, 0)
    return found_hung


def check_wer_recent(app_name: str) -> str:
    """Queries recent Windows Application Error / WER event entries for the given app."""
    if sys.platform != "win32":
        return ""
    safe = "".join(c for c in app_name if c.isalnum() or c in (" ", ".", "-", "_"))
    try:
        ps = (
            f"Get-WinEvent -FilterHashtable @{{LogName='Application'; Id=1000,1002; StartTime=(Get-Date).AddMinutes(-10)}} "
            f"-ErrorAction SilentlyContinue | Where-Object {{ $_.Message -like '*{safe}*' }} | Select-Object -First 1 -ExpandProperty Message"
        )
        proc = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True, timeout=5, check=False)
        return (proc.stdout or "").strip()[:240]
    except Exception:
        return ""


def recover_app(app_name: str, target_cmd: str, max_retries: int = 2) -> Dict[str, Any]:
    """Closes hung matching processes and retries launching with alternate strategies up to max_retries."""
    killed = 0
    q = app_name.lower().strip()
    for p in psutil.process_iter(["name"]):
        try:
            if q and q in (p.info.get("name") or "").lower():
                p.terminate()
                killed += 1
        except Exception:
            continue

    methods = [
        lambda: os.startfile(target_cmd) if sys.platform == "win32" else subprocess.Popen([target_cmd]),
        lambda: subprocess.Popen(["cmd.exe", "/c", "start", "", target_cmd], shell=False) if sys.platform == "win32" else subprocess.Popen([target_cmd]),
    ]
    last_err = ""
    for attempt in range(min(max_retries, len(methods))):
        try:
            methods[attempt]()
            record_app_issue(app_name, f"Recovered on retry {attempt + 1} (closed {killed} hung proc)", True)
            return {"ok": True, "attempt": attempt + 1, "closed_hung": killed}
        except Exception as exc:
            last_err = str(exc)

    record_app_issue(app_name, f"Recovery failed: {last_err}", False)
    return {"ok": False, "error": last_err, "closed_hung": killed}


def build_self_snapshot(
    active_persona: Dict[str, Any],
    settings: Dict[str, Any],
    brain_connected: List[str],
    brain_warm: bool,
    full_access_state: str,
    mic_mode: str,
    voice_locked: bool,
    active_tool_count: int,
    installed_app_count: int,
    task_state: Dict[str, Any],
    recent_errors: List[str],
) -> Dict[str, Any]:
    return {
        "persona": active_persona.get("name", "Vayu"),
        "connected_brains": brain_connected,
        "realtime_session_warm": brain_warm,
        "permission_level": full_access_state,
        "mic_state": mic_mode,
        "owner_voice_lock": voice_locked,
        "active_tools_passing": active_tool_count,
        "installed_apps_detected": installed_app_count,
        "current_task": task_state,
        "recent_errors": recent_errors[-5:],
        "platform": sys.platform,
        "failure_history_apps": list(_load_history().keys())[:15],
        "summary_text": (
            f"Main {active_persona.get('name', 'Vayu')} hoon. "
            f"Brain: {', '.join(brain_connected) if brain_connected else 'offline'}. "
            f"Warm: {'haan' if brain_warm else 'nahi'}. "
            f"Access: {full_access_state}. "
            f"Tools ready: {active_tool_count}. "
            f"Apps detected: {installed_app_count}."
        ),
    }
