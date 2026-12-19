import base64
import ctypes
from io import BytesIO
import os
from pathlib import Path
import shutil
import subprocess
import sys
from typing import Any, Awaitable, Callable, Dict, List, Set, Tuple
import urllib.parse
import webbrowser

import psutil
import pyautogui

from agent_engine import create_real_document, log_agent_action
from security import load_tools_config, safe_resolve_path
from system_scan import run_system_scan, scan_installed_apps

pyautogui.FAILSAFE = True

DEFAULT_DESTRUCTIVE: Set[str] = {
    "delete_path",
    "format_drive",
    "registry_write",
    "install_package",
    "uninstall_package",
    "empty_recycle_bin",
    "shutdown_pc",
    "restart_pc",
    "close_app",
}

ELEVATED_ACTIONS: Set[str] = {
    "format_drive",
    "registry_write",
    "install_package",
    "uninstall_package",
}

ALL_TOOL_DEFS: List[Dict[str, Any]] = [
    {"name": "open_app", "group": "apps", "description": "Launch a Windows application by name or executable.", "parameters": {"type": "object", "properties": {"app_name": {"type": "string"}}, "required": ["app_name"]}},
    {"name": "close_app", "group": "apps", "description": "Terminate running processes matching name.", "parameters": {"type": "object", "properties": {"app_name": {"type": "string"}}, "required": ["app_name"]}},
    {"name": "list_running_apps", "group": "core", "description": "List active running processes.", "parameters": {"type": "object", "properties": {"limit": {"type": "integer"}}}},
    {"name": "list_installed_apps", "group": "win32", "description": "List installed Windows applications from the Registry.", "parameters": {"type": "object", "properties": {"query": {"type": "string"}}}},
    {"name": "list_open_windows", "group": "windows", "description": "List titles of visible desktop windows.", "parameters": {"type": "object", "properties": {}}},
    {"name": "focus_window", "group": "windows", "description": "Bring a window whose title matches query to the foreground.", "parameters": {"type": "object", "properties": {"title": {"type": "string"}}, "required": ["title"]}},
    {"name": "minimize_window", "group": "windows", "description": "Minimize a window matching title.", "parameters": {"type": "object", "properties": {"title": {"type": "string"}}, "required": ["title"]}},
    {"name": "maximize_window", "group": "windows", "description": "Maximize a window matching title.", "parameters": {"type": "object", "properties": {"title": {"type": "string"}}, "required": ["title"]}},
    {"name": "get_volume", "group": "audio", "description": "Get current master speaker volume (0-100) and mute state.", "parameters": {"type": "object", "properties": {}}},
    {"name": "set_volume", "group": "audio", "description": "Set master speaker volume between 0 and 100.", "parameters": {"type": "object", "properties": {"level": {"type": "integer"}}, "required": ["level"]}},
    {"name": "adjust_volume", "group": "audio", "description": "Increase or decrease volume by delta percentage.", "parameters": {"type": "object", "properties": {"delta": {"type": "integer"}}, "required": ["delta"]}},
    {"name": "mute_volume", "group": "audio", "description": "Mute or unmute system master audio.", "parameters": {"type": "object", "properties": {"muted": {"type": "boolean"}}, "required": ["muted"]}},
    {"name": "list_directory", "group": "core", "description": "List files and folders inside a directory path.", "parameters": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]}},
    {"name": "read_text_file", "group": "core", "description": "Read a UTF-8 text file (up to 16KB).", "parameters": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]}},
    {"name": "write_text_file", "group": "core", "description": "Write UTF-8 text to a file path.", "parameters": {"type": "object", "properties": {"path": {"type": "string"}, "content": {"type": "string"}}, "required": ["path", "content"]}},
    {"name": "create_folder", "group": "core", "description": "Create a new folder at the specified path.", "parameters": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]}},
    {"name": "search_files", "group": "core", "description": "Search for files matching a substring under a folder.", "parameters": {"type": "object", "properties": {"folder": {"type": "string"}, "query": {"type": "string"}}, "required": ["folder", "query"]}},
    {"name": "rename_path", "group": "core", "description": "Rename a file or folder.", "parameters": {"type": "object", "properties": {"path": {"type": "string"}, "new_name": {"type": "string"}}, "required": ["path", "new_name"]}},
    {"name": "move_path", "group": "core", "description": "Move a file or folder to a destination path.", "parameters": {"type": "object", "properties": {"src": {"type": "string"}, "dst": {"type": "string"}}, "required": ["src", "dst"]}},
    {"name": "delete_path", "group": "core", "description": "Permanently delete a file or folder.", "parameters": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]}},
    {"name": "open_path", "group": "win32", "description": "Open a file or folder with the default Windows app.", "parameters": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]}},
    {"name": "list_downloads", "group": "core", "description": "List contents of the user's Downloads folder.", "parameters": {"type": "object", "properties": {}}},
    {"name": "list_desktop", "group": "core", "description": "List contents of the user's Desktop folder.", "parameters": {"type": "object", "properties": {}}},
    {"name": "take_screenshot", "group": "display", "description": "Capture the screen as a base64 PNG thumbnail for vision.", "parameters": {"type": "object", "properties": {"max_width": {"type": "integer"}}}},
    {"name": "get_screen_info", "group": "display", "description": "Get primary display resolution and mouse coordinates.", "parameters": {"type": "object", "properties": {}}},
    {"name": "type_text", "group": "display", "description": "Type text into the currently focused window.", "parameters": {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"]}},
    {"name": "press_hotkey", "group": "display", "description": "Press a keyboard shortcut such as ['ctrl', 'c'].", "parameters": {"type": "object", "properties": {"keys": {"type": "array", "items": {"type": "string"}}}, "required": ["keys"]}},
    {"name": "move_mouse", "group": "display", "description": "Move the mouse cursor to (x, y).", "parameters": {"type": "object", "properties": {"x": {"type": "integer"}, "y": {"type": "integer"}}, "required": ["x", "y"]}},
    {"name": "click_mouse", "group": "display", "description": "Click the mouse button at optional (x, y).", "parameters": {"type": "object", "properties": {"x": {"type": "integer"}, "y": {"type": "integer"}, "button": {"type": "string"}}}},
    {"name": "open_url", "group": "core", "description": "Open an http/https URL in the default browser.", "parameters": {"type": "object", "properties": {"url": {"type": "string"}}, "required": ["url"]}},
    {"name": "search_web", "group": "core", "description": "Open a web search in the default browser.", "parameters": {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]}},
    {"name": "open_youtube", "group": "core", "description": "Search YouTube in the default browser.", "parameters": {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]}},
    {"name": "get_system_info", "group": "core", "description": "Return live CPU, RAM, GPU, disk, and OS telemetry.", "parameters": {"type": "object", "properties": {}}},
    {"name": "get_battery_info", "group": "battery", "description": "Return battery charge percentage and charging status.", "parameters": {"type": "object", "properties": {}}},
    {"name": "get_network_info", "group": "core", "description": "Return network interfaces and IPv4 addresses.", "parameters": {"type": "object", "properties": {}}},
    {"name": "lock_pc", "group": "win32", "description": "Lock the Windows workstation.", "parameters": {"type": "object", "properties": {}}},
    {"name": "empty_recycle_bin", "group": "win32", "description": "Empty the Windows Recycle Bin.", "parameters": {"type": "object", "properties": {}}},
    {"name": "shutdown_pc", "group": "win32", "description": "Shut down Windows in 15 seconds.", "parameters": {"type": "object", "properties": {}}},
    {"name": "restart_pc", "group": "win32", "description": "Restart Windows in 15 seconds.", "parameters": {"type": "object", "properties": {}}},
    {"name": "registry_write", "group": "win32", "description": "Write a Windows Registry string value (requires Full Access).", "parameters": {"type": "object", "properties": {"hive": {"type": "string"}, "subkey": {"type": "string"}, "name": {"type": "string"}, "value": {"type": "string"}}, "required": ["hive", "subkey", "name", "value"]}},
    {"name": "install_package", "group": "win32", "description": "Install software via winget (requires Full Access).", "parameters": {"type": "object", "properties": {"package_id": {"type": "string"}}, "required": ["package_id"]}},
    {"name": "uninstall_package", "group": "win32", "description": "Uninstall software via winget (requires Full Access).", "parameters": {"type": "object", "properties": {"package_id": {"type": "string"}}, "required": ["package_id"]}},
    {"name": "format_drive", "group": "win32", "description": "Quick-format a non-system drive (requires Full Access).", "parameters": {"type": "object", "properties": {"drive": {"type": "string"}, "filesystem": {"type": "string"}}, "required": ["drive"]}},
    {"name": "get_brightness", "group": "win32", "description": "Read current laptop/monitor brightness percentage (0-100) via WMI.", "parameters": {"type": "object", "properties": {}}},
    {"name": "set_brightness", "group": "win32", "description": "Set laptop/monitor brightness percentage (0-100) via WMI.", "parameters": {"type": "object", "properties": {"level": {"type": "integer"}}, "required": ["level"]}},
    {"name": "open_installed_apps_settings", "group": "win32", "description": "Open Windows Settings > Installed apps.", "parameters": {"type": "object", "properties": {}}},
    {"name": "create_document", "group": "core", "description": "Create a real .docx, .xlsx, .pptx, or .pdf document in a chosen folder and optionally open it.", "parameters": {"type": "object", "properties": {"folder": {"type": "string"}, "filename": {"type": "string"}, "format": {"type": "string"}, "title": {"type": "string"}, "content": {"type": "string"}, "open_after": {"type": "boolean"}}, "required": ["folder", "filename", "format", "title", "content"]}},
    {"name": "switch_persona", "group": "core", "description": "Switch the active AI persona and reconnect live voice with that character's voice and prompt. Trigger on phrases like 'Jarvis mode', 'Friday ko bulao', 'Venom ban jao', 'Ultron mode'.", "parameters": {"type": "object", "properties": {"name": {"type": "string", "description": "Persona id, name, or archetype."}}, "required": ["name"]}},
]


def get_display_brightness() -> Dict[str, Any]:
    if sys.platform != "win32":
        return {"ok": False, "error": "Brightness control requires Windows WMI."}
    try:
        proc = subprocess.run(
            ["powershell", "-NoProfile", "-Command", "(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness).CurrentBrightness"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        raw = (proc.stdout or "").strip().splitlines()
        if raw and raw[0].strip().isdigit():
            return {"ok": True, "brightness": int(raw[0].strip())}
        return {"ok": False, "error": "External desktop monitors may not expose WMI brightness."}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


def set_display_brightness(level: int) -> Dict[str, Any]:
    lvl = max(5, min(100, int(level)))
    if sys.platform != "win32":
        return {"ok": False, "error": "Brightness control requires Windows WMI."}
    try:
        ps = f"(Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightnessMethods).WmiSetBrightness(1,{lvl})"
        proc = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True, timeout=5, check=False)
        if proc.returncode == 0:
            return {"ok": True, "brightness": lvl}
        return {"ok": False, "error": (proc.stderr or "WMI brightness change unsupported on this display.").strip()[:180]}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


def _get_volume_interface():
    import comtypes
    from pycaw.pycaw import AudioUtilities, IAudioEndpointVolume

    comtypes.CoInitialize()
    devices = AudioUtilities.GetSpeakers()
    iface = devices.Activate(IAudioEndpointVolume._iid_, comtypes.CLSCTX_ALL, None)
    return ctypes.cast(iface, ctypes.POINTER(IAudioEndpointVolume))


def _probe_group_health() -> Dict[str, Tuple[bool, str]]:
    results: Dict[str, Tuple[bool, str]] = {"core": (True, "ok"), "apps": (True, "ok")}
    if sys.platform == "win32":
        results["win32"] = (True, "ok")
        try:
            _get_volume_interface()
            results["audio"] = (True, "ok")
        except Exception as exc:
            results["audio"] = (False, f"No active audio endpoint: {exc}")
        try:
            import pywinauto  # noqa: F401
            results["windows"] = (True, "ok")
        except Exception as exc:
            results["windows"] = (False, f"pywinauto unavailable: {exc}")
    else:
        results["win32"] = (False, "Windows-only API")
        results["audio"] = (False, "pycaw requires Windows Core Audio")
        results["windows"] = (False, "pywinauto requires Windows UIA")

    try:
        w, h = pyautogui.size()
        results["display"] = (w > 0 and h > 0, "ok" if (w > 0 and h > 0) else "No display detected")
    except Exception as exc:
        results["display"] = (False, f"Display unavailable: {exc}")

    try:
        batt = psutil.sensors_battery()
        results["battery"] = (batt is not None, "ok" if batt is not None else "No battery detected (desktop PC)")
    except Exception as exc:
        results["battery"] = (False, str(exc))

    return results


def build_tool_registry() -> Dict[str, Any]:
    """Run live capability health checks and apply config/tools.json overrides."""
    cfg = load_tools_config()
    disabled = {str(x).strip().lower() for x in cfg.get("disabled", [])}
    desc_overrides = cfg.get("description_overrides", {}) if isinstance(cfg.get("description_overrides"), dict) else {}
    confirm_set = set(cfg.get("require_confirmation", list(DEFAULT_DESTRUCTIVE)))
    group_health = _probe_group_health()

    active_tools: List[Dict[str, Any]] = []
    excluded_tools: List[Dict[str, str]] = []

    for tool in ALL_TOOL_DEFS:
        name = tool["name"]
        group = tool.get("group", "core")
        if name.lower() in disabled:
            excluded_tools.append({"name": name, "reason": "Disabled in config/tools.json"})
            continue
        ok, reason = group_health.get(group, (True, "ok"))
        if not ok:
            excluded_tools.append({"name": name, "reason": reason})
            continue
        active_tools.append(
            {
                "name": name,
                "description": str(desc_overrides.get(name, tool["description"])),
                "parameters": tool["parameters"],
            }
        )

    return {
        "active_tools": active_tools,
        "excluded_tools": excluded_tools,
        "active_count": len(active_tools),
        "configured_count": len(ALL_TOOL_DEFS),
        "confirm_tools": confirm_set,
    }


def _app_aliases(name: str) -> str:
    aliases = {
        "notepad": "notepad.exe",
        "calculator": "calc.exe",
        "calc": "calc.exe",
        "paint": "mspaint.exe",
        "explorer": "explorer.exe",
        "cmd": "cmd.exe",
        "terminal": "wt.exe",
        "task manager": "taskmgr.exe",
        "settings": "ms-settings:",
        "chrome": "chrome",
        "edge": "msedge",
        "vscode": "code",
    }
    return aliases.get(name.strip().lower(), name.strip())


def capture_screenshot_b64(max_width: int = 1280) -> Dict[str, Any]:
    img = pyautogui.screenshot()
    orig_w, orig_h = img.size
    if orig_w > max_width:
        ratio = max_width / float(orig_w)
        img = img.resize((max_width, int(orig_h * ratio)))
    buf = BytesIO()
    img.save(buf, format="PNG")
    return {
        "width": img.size[0],
        "height": img.size[1],
        "orig_width": orig_w,
        "orig_height": orig_h,
        "mime_type": "image/png",
        "image_base64": base64.b64encode(buf.getvalue()).decode("ascii"),
    }


def list_window_titles() -> List[str]:
    if sys.platform != "win32":
        return []
    from pywinauto import Desktop

    titles = []
    for win in Desktop(backend="uia").windows():
        try:
            t = (win.window_text() or "").strip()
            if t and win.is_visible():
                titles.append(t)
        except Exception:
            continue
    return titles


def _find_window(title_query: str):
    from pywinauto import Desktop

    q = title_query.lower().strip()
    for win in Desktop(backend="uia").windows():
        try:
            t = (win.window_text() or "").strip()
            if t and q in t.lower():
                return win
        except Exception:
            continue
    return None


async def execute_tool(
    name: str,
    args: Dict[str, Any],
    confirm_cb: Callable[[str, Dict[str, Any], str], Awaitable[bool]],
    persona_switch_cb: Callable[[str], Awaitable[Dict[str, Any]]],
    confirm_tools: Set[str] | None = None,
    confirm_enabled: bool = True,
    elevated_cb: Callable[[str, Dict[str, Any]], Awaitable[Dict[str, Any]]] | None = None,
) -> Dict[str, Any]:
    args = args or {}
    gated = confirm_tools if confirm_tools is not None else DEFAULT_DESTRUCTIVE

    if name == "switch_persona":
        return await persona_switch_cb(str(args.get("name", "")))

    if confirm_enabled and name in gated:
        reasons = {
            "delete_path": "Permanently deletes file or folder from disk.",
            "format_drive": "Irreversible: formats the selected drive.",
            "registry_write": "Irreversible: modifies the Windows Registry.",
            "install_package": "Installs software using winget (elevated).",
            "uninstall_package": "Uninstalls software using winget (elevated).",
            "empty_recycle_bin": "Permanently empties the Windows Recycle Bin.",
            "shutdown_pc": "Shuts down your computer in 15 seconds.",
            "restart_pc": "Restarts your computer in 15 seconds.",
            "close_app": "Force-closes matching running processes.",
        }
        approved = await confirm_cb(name, args, reasons.get(name, "Requires confirmation by config/tools.json."))
        if not approved:
            return {"ok": False, "cancelled": True, "message": "User declined confirmation."}

    if name in ELEVATED_ACTIONS:
        if elevated_cb is None:
            return {"ok": False, "error": "Full access is OFF. Grant access in Settings first."}
        return await elevated_cb(name, args)

    try:
        if name == "open_app":
            target = _app_aliases(str(args["app_name"]))
            if sys.platform == "win32":
                os.startfile(target)  # noqa: S606
            else:
                subprocess.Popen([target])
            return {"ok": True, "launched": target}

        if name == "close_app":
            q = str(args["app_name"]).lower().strip()
            killed = []
            for p in psutil.process_iter(["pid", "name"]):
                if q in (p.info.get("name") or "").lower():
                    p.terminate()
                    killed.append(p.info["name"])
            return {"ok": True, "terminated": killed}

        if name == "list_running_apps":
            limit = int(args.get("limit") or 30)
            procs = sorted({p.info["name"] for p in psutil.process_iter(["name"]) if p.info.get("name")})
            return {"ok": True, "apps": procs[:limit], "total": len(procs)}

        if name == "list_installed_apps":
            q = str(args.get("query") or "").lower().strip()
            apps = scan_installed_apps()
            if q:
                apps = [a for a in apps if q in a["name"].lower()]
            return {"ok": True, "apps": apps[:80], "total": len(apps)}

        if name == "list_open_windows":
            return {"ok": True, "windows": list_window_titles()[:40]}

        if name in ("focus_window", "minimize_window", "maximize_window"):
            win = _find_window(str(args["title"]))
            if not win:
                return {"ok": False, "error": f"No window matching '{args['title']}'."}
            if name == "focus_window":
                win.set_focus()
            elif name == "minimize_window":
                win.minimize()
            else:
                win.maximize()
            return {"ok": True, "window": win.window_text()}

        if name == "get_volume":
            vol = _get_volume_interface()
            return {"ok": True, "volume": round(vol.GetMasterVolumeLevelScalar() * 100), "muted": bool(vol.GetMute())}

        if name == "set_volume":
            lvl = max(0, min(100, int(args["level"])))
            vol = _get_volume_interface()
            vol.SetMasterVolumeLevelScalar(lvl / 100.0, None)
            return {"ok": True, "volume": lvl}

        if name == "adjust_volume":
            delta = int(args["delta"])
            vol = _get_volume_interface()
            cur = round(vol.GetMasterVolumeLevelScalar() * 100)
            nxt = max(0, min(100, cur + delta))
            vol.SetMasterVolumeLevelScalar(nxt / 100.0, None)
            return {"ok": True, "volume": nxt}

        if name == "mute_volume":
            muted = bool(args["muted"])
            vol = _get_volume_interface()
            vol.SetMute(1 if muted else 0, None)
            return {"ok": True, "muted": muted}

        if name == "list_directory":
            p = safe_resolve_path(str(args["path"]))
            entries = sorted(p.iterdir(), key=lambda x: x.name.lower())
            return {"ok": True, "path": str(p), "entries": [e.name + ("/" if e.is_dir() else "") for e in entries[:100]]}

        if name == "read_text_file":
            p = safe_resolve_path(str(args["path"]))
            return {"ok": True, "path": str(p), "content": p.read_text(encoding="utf-8", errors="replace")[:16000]}

        if name == "write_text_file":
            p = safe_resolve_path(str(args["path"]))
            if p.exists():
                approved = await confirm_cb(name, {"path": str(p)}, "Overwrites an existing file.")
                if not approved:
                    return {"ok": False, "cancelled": True}
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(str(args["content"]), encoding="utf-8")
            return {"ok": True, "path": str(p)}

        if name == "create_folder":
            p = safe_resolve_path(str(args["path"]))
            p.mkdir(parents=True, exist_ok=True)
            return {"ok": True, "path": str(p)}

        if name == "search_files":
            root = safe_resolve_path(str(args["folder"]))
            q = str(args["query"]).lower()
            matches = []
            for dirpath, _dirnames, filenames in os.walk(root):
                for fn in filenames:
                    if q in fn.lower():
                        matches.append(str(Path(dirpath) / fn))
                        if len(matches) >= 50:
                            return {"ok": True, "matches": matches}
            return {"ok": True, "matches": matches}

        if name == "rename_path":
            p = safe_resolve_path(str(args["path"]))
            dst = p.with_name(Path(str(args["new_name"])).name)
            p.rename(dst)
            return {"ok": True, "path": str(dst)}

        if name == "move_path":
            src = safe_resolve_path(str(args["src"]))
            dst = safe_resolve_path(str(args["dst"]))
            if dst.exists():
                approved = await confirm_cb(name, {"src": str(src), "dst": str(dst)}, "Destination exists and may be overwritten.")
                if not approved:
                    return {"ok": False, "cancelled": True}
            shutil.move(str(src), str(dst))
            return {"ok": True, "dst": str(dst)}

        if name == "delete_path":
            p = safe_resolve_path(str(args["path"]))
            if p.is_dir():
                shutil.rmtree(p)
            elif p.exists():
                p.unlink()
            return {"ok": True, "deleted": str(p)}

        if name == "open_path":
            p = safe_resolve_path(str(args["path"]))
            if sys.platform == "win32":
                os.startfile(str(p))  # noqa: S606
            return {"ok": True, "opened": str(p)}

        if name == "list_downloads":
            p = Path.home() / "Downloads"
            items = [e.name + ("/" if e.is_dir() else "") for e in sorted(p.iterdir())[:80]] if p.exists() else []
            return {"ok": True, "path": str(p), "items": items}

        if name == "list_desktop":
            p = Path.home() / "Desktop"
            items = [e.name + ("/" if e.is_dir() else "") for e in sorted(p.iterdir())[:80]] if p.exists() else []
            return {"ok": True, "path": str(p), "items": items}

        if name == "take_screenshot":
            return {"ok": True, **capture_screenshot_b64(int(args.get("max_width") or 1280))}

        if name == "get_screen_info":
            w, h = pyautogui.size()
            x, y = pyautogui.position()
            return {"ok": True, "width": w, "height": h, "mouse_x": x, "mouse_y": y}

        if name == "type_text":
            pyautogui.write(str(args["text"]), interval=0.015)
            return {"ok": True}

        if name == "press_hotkey":
            keys = [str(k).lower() for k in args.get("keys", [])]
            if not keys:
                return {"ok": False, "error": "No keys specified."}
            pyautogui.hotkey(*keys)
            return {"ok": True, "keys": keys}

        if name == "move_mouse":
            pyautogui.moveTo(int(args["x"]), int(args["y"]), duration=0.2)
            return {"ok": True}

        if name == "click_mouse":
            btn = str(args.get("button") or "left")
            if args.get("x") is not None and args.get("y") is not None:
                pyautogui.click(int(args["x"]), int(args["y"]), button=btn)
            else:
                pyautogui.click(button=btn)
            return {"ok": True}

        if name == "open_url":
            url = str(args["url"]).strip()
            parsed = urllib.parse.urlparse(url)
            if parsed.scheme not in ("http", "https"):
                return {"ok": False, "error": "Only http/https URLs are allowed."}
            webbrowser.open(url)
            return {"ok": True, "url": url}

        if name == "search_web":
            q = urllib.parse.quote_plus(str(args["query"]))
            url = f"https://www.google.com/search?q={q}"
            webbrowser.open(url)
            return {"ok": True, "url": url}

        if name == "open_youtube":
            q = urllib.parse.quote_plus(str(args["query"]))
            url = f"https://www.youtube.com/results?search_query={q}"
            webbrowser.open(url)
            return {"ok": True, "url": url}

        if name == "get_system_info":
            return {"ok": True, **run_system_scan()}

        if name == "get_battery_info":
            batt = psutil.sensors_battery()
            if not batt:
                return {"ok": True, "battery": None, "note": "No battery detected (desktop PC)."}
            return {"ok": True, "percent": batt.percent, "plugged_in": batt.power_plugged}

        if name == "get_network_info":
            out = {}
            for iface, addrs in psutil.net_if_addrs().items():
                ipv4 = [a.address for a in addrs if getattr(a.family, "name", "") == "AF_INET"]
                if ipv4:
                    out[iface] = ipv4
            return {"ok": True, "interfaces": out}

        if name == "lock_pc":
            if sys.platform == "win32":
                ctypes.windll.user32.LockWorkStation()
            return {"ok": True}

        if name == "empty_recycle_bin":
            if sys.platform == "win32":
                ctypes.windll.shell32.SHEmptyRecycleBinW(None, None, 0x07)
            return {"ok": True}

        if name == "shutdown_pc":
            if sys.platform == "win32":
                subprocess.Popen(["shutdown", "/s", "/t", "15"])
            return {"ok": True, "scheduled_seconds": 15}

        if name == "restart_pc":
            if sys.platform == "win32":
                subprocess.Popen(["shutdown", "/r", "/t", "15"])
            return {"ok": True, "scheduled_seconds": 15}

        if name == "get_brightness":
            return get_display_brightness()

        if name == "set_brightness":
            res = set_display_brightness(int(args["level"]))
            log_agent_action(name, "ok" if res.get("ok") else "error", f"Brightness -> {args['level']}%")
            return res

        if name == "open_installed_apps_settings":
            if sys.platform == "win32":
                os.startfile("ms-settings:appsfeatures")  # noqa: S606
            return {"ok": True}

        if name == "create_document":
            out_path = create_real_document(
                folder=str(args["folder"]),
                filename=str(args["filename"]),
                fmt=str(args["format"]),
                title=str(args["title"]),
                content=str(args["content"]),
            )
            if args.get("open_after", True) and sys.platform == "win32":
                os.startfile(str(out_path))  # noqa: S606
            log_agent_action(name, "ok", f"Created {out_path.name}")
            return {"ok": True, "path": str(out_path)}

        return {"ok": False, "error": f"Unknown tool: {name}"}
    except Exception as exc:
        log_agent_action(name, "error", str(exc))
        return {"ok": False, "error": str(exc)}
