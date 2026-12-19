"""Elevated helper process for Vayu (started ONLY after user approves Windows UAC once).

Connects over an authenticated local Windows Named Pipe rejecting remote clients,
verifies launching process PID and session HMAC token, stays idle until receiving
direct user-originated actions, and logs every action locally.
"""

import argparse
import ctypes
from ctypes import wintypes
import datetime
import hmac
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from typing import Any, Dict

PIPE_ACCESS_DUPLEX = 0x00000003
PIPE_TYPE_MESSAGE = 0x00000004
PIPE_READMODE_MESSAGE = 0x00000002
PIPE_WAIT = 0x00000000
PIPE_REJECT_REMOTE_CLIENTS = 0x00000008
INVALID_HANDLE_VALUE = wintypes.HANDLE(-1).value
UNTRUSTED_ORIGINS = {"web", "file", "email", "screenshot", "external", "tool"}

DATA_DIR = Path(os.environ.get("VAYU_DATA_DIR") or (Path.home() / ".vayu"))
LOG_FILE = DATA_DIR / "logs" / "elevated-actions.log"


def log_action(action: str, summary: str, status: str) -> None:
    try:
        LOG_FILE.parent.mkdir(parents=True, exist_ok=True)
        ts = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
        line = f"[{ts}] action={action} status={status} detail={summary[:220]}\n"
        with LOG_FILE.open("a", encoding="utf-8") as f:
            f.write(line)
    except Exception:
        pass


def send_pipe_request(pipe_name: str, token: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    """Client helper used by main.py to talk to the running elevated helper."""
    if sys.platform != "win32":
        return {"ok": False, "error": "Elevated named pipe is Windows-only."}
    full_path = rf"\\.\pipe\{pipe_name}"
    msg = json.dumps({**payload, "token": token}).encode("utf-8")
    with open(full_path, "r+b", buffering=0) as pipe:
        pipe.write(msg)
        resp = pipe.read(65536)
        return json.loads(resp.decode("utf-8"))


def _execute_elevated(action: str, args: Dict[str, Any]) -> Dict[str, Any]:
    if action == "ping":
        return {"ok": True, "state": "idle"}

    if action == "open_app":
        raw_app = str(args.get("app") or args.get("name") or "").strip().lower()
        app_map = {
            "notepad": ["notepad.exe"],
            "calculator": ["calc.exe"],
            "calc": ["calc.exe"],
            "paint": ["mspaint.exe"],
            "explorer": ["explorer.exe"],
        }
        cmd = app_map.get(raw_app)
        if not cmd:
            return {"ok": False, "error": f"App '{raw_app}' is not in the elevated allowlist."}
        proc = subprocess.Popen(cmd, shell=False)
        return {"ok": True, "app": raw_app, "pid": proc.pid, "command": cmd[0]}

    if action == "delete_path":
        raw_path = str(args.get("path", "")).strip()
        if not raw_path:
            return {"ok": False, "error": "Missing path."}
        target = Path(raw_path).resolve()
        if len(target.parts) <= 1:
            return {"ok": False, "error": "Refusing to delete a root drive path."}
        if target.is_dir():
            shutil.rmtree(target)
        elif target.exists():
            target.unlink()
        return {"ok": True, "deleted": str(target)}

    if action == "registry_write":
        import winreg

        hive_map = {"HKCU": winreg.HKEY_CURRENT_USER, "HKLM": winreg.HKEY_LOCAL_MACHINE}
        hive = hive_map.get(str(args.get("hive", "HKCU")).upper())
        if hive is None:
            return {"ok": False, "error": "Hive must be HKCU or HKLM."}
        subkey = str(args["subkey"])
        name = str(args["name"])
        value = str(args["value"])
        with winreg.CreateKey(hive, subkey) as k:
            winreg.SetValueEx(k, name, 0, winreg.REG_SZ, value)
        return {"ok": True, "key": f"{args.get('hive')}\\{subkey}\\{name}"}

    if action == "install_package":
        pkg_id = str(args.get("package_id", "")).strip()
        if not pkg_id or any(c in pkg_id for c in "&|;<>`\"'"):
            return {"ok": False, "error": "Invalid package id."}
        proc = subprocess.run(
            ["winget", "install", "--id", pkg_id, "--silent", "--accept-package-agreements", "--accept-source-agreements"],
            capture_output=True,
            text=True,
            timeout=180,
            check=False,
        )
        return {"ok": proc.returncode == 0, "output": (proc.stdout or proc.stderr)[:800]}

    if action == "uninstall_package":
        pkg_id = str(args.get("package_id", "")).strip()
        if not pkg_id or any(c in pkg_id for c in "&|;<>`\"'"):
            return {"ok": False, "error": "Invalid package id."}
        proc = subprocess.run(
            ["winget", "uninstall", "--id", pkg_id, "--silent"],
            capture_output=True,
            text=True,
            timeout=180,
            check=False,
        )
        return {"ok": proc.returncode == 0, "output": (proc.stdout or proc.stderr)[:800]}

    if action == "format_drive":
        letter = str(args.get("drive", "")).strip().upper().rstrip(":\\")
        if len(letter) != 1 or not letter.isalpha() or letter == "C":
            return {"ok": False, "error": "Refusing unsafe drive target (system drive C: blocked)."}
        fs = str(args.get("filesystem", "NTFS")).upper()
        if fs not in ("NTFS", "EXFAT", "FAT32"):
            return {"ok": False, "error": "Unsupported filesystem."}
        proc = subprocess.run(
            ["format", f"{letter}:", f"/FS:{fs}", "/Q", "/Y"],
            capture_output=True,
            text=True,
            timeout=120,
            check=False,
        )
        return {"ok": proc.returncode == 0, "output": (proc.stdout or proc.stderr)[:600]}

    return {"ok": False, "error": f"Unknown elevated action: {action}"}


def run_server(pipe_name: str, token: str, allow_pid: int) -> None:
    if sys.platform != "win32":
        log_action("startup", "Non-Windows platform; helper exiting.", "skipped")
        return

    kernel32 = ctypes.windll.kernel32
    full_pipe = rf"\\.\pipe\{pipe_name}"
    log_action("startup", f"Listening on {pipe_name} (pid lock={allow_pid})", "idle")

    while True:
        handle = kernel32.CreateNamedPipeW(
            full_pipe,
            PIPE_ACCESS_DUPLEX,
            PIPE_TYPE_MESSAGE | PIPE_READMODE_MESSAGE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            1,
            65536,
            65536,
            0,
            None,
        )
        if handle == INVALID_HANDLE_VALUE:
            log_action("pipe", "CreateNamedPipeW failed", "error")
            break

        try:
            connected = kernel32.ConnectNamedPipe(handle, None) or kernel32.GetLastError() == 535
            if not connected:
                continue

            client_pid = wintypes.DWORD(0)
            if allow_pid > 0 and kernel32.GetNamedPipeClientProcessId(handle, ctypes.byref(client_pid)):
                if client_pid.value != allow_pid:
                    # Also allow direct child/parent PID? Strictly reject mismatched callers.
                    log_action("auth", f"Rejected unauthorized pid={client_pid.value}", "denied")
                    err = json.dumps({"ok": False, "error": "Unauthorized caller PID."}).encode("utf-8")
                    written = wintypes.DWORD(0)
                    kernel32.WriteFile(handle, err, len(err), ctypes.byref(written), None)
                    continue

            buf = ctypes.create_string_buffer(65536)
            read_bytes = wintypes.DWORD(0)
            if not kernel32.ReadFile(handle, buf, 65536, ctypes.byref(read_bytes), None):
                continue

            req = json.loads(buf.raw[: read_bytes.value].decode("utf-8"))
            if not hmac.compare_digest(str(req.get("token", "")), token):
                log_action("auth", "Invalid session token", "denied")
                resp = {"ok": False, "error": "Unauthorized token."}
            elif req.get("action") == "revoke":
                log_action("revoke", "User revoked full access", "stopped")
                resp_bytes = json.dumps({"ok": True, "revoked": True}).encode("utf-8")
                written = wintypes.DWORD(0)
                kernel32.WriteFile(handle, resp_bytes, len(resp_bytes), ctypes.byref(written), None)
                break
            elif str(req.get("origin", "")).lower() in UNTRUSTED_ORIGINS or req.get("origin") != "user":
                log_action(str(req.get("action", "")), f"Blocked untrusted origin={req.get('origin')}", "blocked")
                resp = {"ok": False, "error": "Refused: helper acts ONLY on direct user voice commands (voice only)."}
            else:
                action = str(req.get("action", ""))
                args = req.get("args") if isinstance(req.get("args"), dict) else {}
                resp = _execute_elevated(action, args)
                log_action(action, json.dumps({k: v for k, v in args.items() if k != "token"}), "ok" if resp.get("ok") else "error")

            out = json.dumps(resp).encode("utf-8")
            written = wintypes.DWORD(0)
            kernel32.WriteFile(handle, out, len(out), ctypes.byref(written), None)
        except Exception as exc:
            log_action("error", str(exc), "error")
        finally:
            kernel32.DisconnectNamedPipe(handle)
            kernel32.CloseHandle(handle)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--pipe", required=True)
    parser.add_argument("--token", required=True)
    parser.add_argument("--allow-pid", type=int, default=0)
    args = parser.parse_args()
    run_server(args.pipe, args.token, args.allow_pid)


if __name__ == "__main__":
    main()
