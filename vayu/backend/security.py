import json
import os
from pathlib import Path
import hashlib
import sys
from typing import Any, Dict

DATA_DIR = Path(os.environ.get("VAYU_DATA_DIR") or (Path.home() / ".vayu"))
DATA_DIR.mkdir(parents=True, exist_ok=True)
SETTINGS_PATH = DATA_DIR / "settings.json"
MODELS_DIR = DATA_DIR / "models"
MODELS_DIR.mkdir(parents=True, exist_ok=True)
LOGS_DIR = DATA_DIR / "logs"
LOGS_DIR.mkdir(parents=True, exist_ok=True)
CONFIG_DIR = Path(os.environ.get("VAYU_CONFIG_DIR") or (Path(__file__).resolve().parent.parent / "config"))


def load_json_file(path: Path, fallback: Dict[str, Any]) -> Dict[str, Any]:
    if not path.exists():
        return dict(fallback)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return {**fallback, **data}
    except Exception:
        pass
    return dict(fallback)


def load_app_config() -> Dict[str, Any]:
    defaults: Dict[str, Any] = {
        "wake_word": "vayu",
        "default_brain": "auto",
        "default_persona": "jarvis",
        "reconnect": {"max_attempts": 6, "base_delay_ms": 1000, "max_delay_ms": 15000},
        "canvas": {
            "target_fps": 60,
            "min_fps_before_step_down": 45,
            "weak_ram_gb": 8,
            "weak_cores": 4,
            "budgets": {"low": 90, "balanced": 180, "high": 280},
        },
        "models": {
            "gemini_text": "gemini-helium",
            "gemini_live": "models/gemini-4-live",
            "claude_text": "claude-sonnet-4-20250514",
            "vad_url": "https://raw.githubusercontent.com/snakers4/silero-vad/master/src/silero_vad/data/silero_vad.onnx",
        },
    }
    return load_json_file(CONFIG_DIR / "app.json", defaults)


def load_tools_config() -> Dict[str, Any]:
    defaults: Dict[str, Any] = {
        "disabled": [],
        "require_confirmation": ["delete_path", "empty_recycle_bin", "shutdown_pc", "restart_pc", "close_app"],
        "description_overrides": {},
    }
    return load_json_file(CONFIG_DIR / "tools.json", defaults)


def load_settings() -> Dict[str, Any]:
    cfg = load_app_config()
    fu = cfg.get("followups", {})
    defaults: Dict[str, Any] = {
        "brain": cfg.get("default_brain", "auto"),
        "default_persona": cfg.get("default_persona", "jarvis"),
        "onboarding_done": False,
        "onboarding_step": 1,
        "language": "hinglish",
        "confirm_irreversible": bool(cfg.get("full_access", {}).get("confirm_irreversible", True)),
        "remember_full_access": False,
        "second_factor_required": True,
        "voice_strictness": float(cfg.get("voice_auth", {}).get("default_strictness", 0.76)),
        "owner_name": "",
        "followups_enabled": bool(fu.get("enabled", True)),
        "max_checkins_per_day": int(fu.get("max_per_day", 3)),
        "quiet_start": str(fu.get("quiet_start", "22:00")),
        "quiet_end": str(fu.get("quiet_end", "08:00")),
        "dnd_enabled": False,
        "agent_max_steps": 8,
        "agent_max_seconds": 120,
        "ask_first_private": True,
        "ask_first_send": True,
        "habit_learning_enabled": False,
        "habit_auto_open": False,
        "habit_max_suggestions_per_day": 2,
        "habit_min_repeats": 3,
        "habit_exclusions": [],
    }
    return load_json_file(SETTINGS_PATH, defaults)


def save_settings(settings: Dict[str, Any]) -> None:
    # Settings only stores non-secret preferences; keys, voice embeddings & PIN hash live in Electron safeStorage.
    lang = str(settings.get("language", "hinglish")).lower()
    clean = {
        "brain": settings.get("brain", "auto"),
        "default_persona": settings.get("default_persona", "jarvis"),
        "onboarding_done": bool(settings.get("onboarding_done", False)),
        "onboarding_step": max(1, min(13, int(settings.get("onboarding_step", 1)))),
        "language": "en" if lang == "en" else "hinglish",
        "confirm_irreversible": bool(settings.get("confirm_irreversible", True)),
        "remember_full_access": bool(settings.get("remember_full_access", False)),
        "second_factor_required": bool(settings.get("second_factor_required", True)),
        "voice_strictness": max(0.5, min(0.95, float(settings.get("voice_strictness", 0.76)))),
        "owner_name": str(settings.get("owner_name", "")).strip()[:60],
        "followups_enabled": bool(settings.get("followups_enabled", True)),
        "max_checkins_per_day": max(0, min(10, int(settings.get("max_checkins_per_day", 3)))),
        "quiet_start": str(settings.get("quiet_start", "22:00")).strip()[:5],
        "quiet_end": str(settings.get("quiet_end", "08:00")).strip()[:5],
        "dnd_enabled": bool(settings.get("dnd_enabled", False)),
        "agent_max_steps": max(1, min(25, int(settings.get("agent_max_steps", 8)))),
        "agent_max_seconds": max(15, min(600, int(settings.get("agent_max_seconds", 120)))),
        "ask_first_private": bool(settings.get("ask_first_private", True)),
        "ask_first_send": bool(settings.get("ask_first_send", True)),
        "habit_learning_enabled": bool(settings.get("habit_learning_enabled", False)),
        "habit_auto_open": bool(settings.get("habit_auto_open", False)),
        "habit_max_suggestions_per_day": max(0, min(10, int(settings.get("habit_max_suggestions_per_day", 2)))),
        "habit_min_repeats": max(2, min(15, int(settings.get("habit_min_repeats", 3)))),
        "habit_exclusions": [str(x).strip().lower()[:40] for x in (settings.get("habit_exclusions") or []) if str(x).strip()][:50],
    }
    SETTINGS_PATH.write_text(json.dumps(clean, indent=2), encoding="utf-8")


def log_crash(label: str, detail: str) -> None:
    try:
        fp = LOGS_DIR / "backend-crash.log"
        # Scrub potential API key patterns before writing any crash entry.
        safe = detail.replace("AIza", "[REDACTED]").replace("sk-ant-", "[REDACTED]")
        with fp.open("a", encoding="utf-8") as f:
            f.write(f"[{label}] {safe[:1200]}\n")
    except Exception:
        pass


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def safe_resolve_path(user_path: str) -> Path:
    expanded = os.path.expandvars(os.path.expanduser(user_path.strip()))
    resolved = Path(expanded).resolve()
    home = Path.home().resolve()
    allowed_roots = [home]
    if sys.platform == "win32":
        for drive in ("C:\\", "D:\\", "E:\\", "F:\\"):
            dp = Path(drive)
            if dp.exists():
                allowed_roots.append(dp.resolve())
    if not any(resolved == r or str(resolved).startswith(str(r).rstrip(os.sep) + os.sep) for r in allowed_roots):
        raise ValueError(f"Path outside permitted directories: {resolved}")
    return resolved
