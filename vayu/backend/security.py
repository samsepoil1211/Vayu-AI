import hashlib
import json
import os
from pathlib import Path
import re
import sys
import time
from typing import Any, Dict, List

if sys.platform == "win32" and os.environ.get("APPDATA"):
    _default_data_dir = Path(os.environ["APPDATA"]) / "Vayu"
else:
    _default_data_dir = Path.home() / ".vayu"

DATA_DIR = Path(os.environ.get("VAYU_DATA_DIR") or _default_data_dir)
DATA_DIR.mkdir(parents=True, exist_ok=True)
SETTINGS_PATH = DATA_DIR / "settings.json"
MODELS_DIR = DATA_DIR / "models"
MODELS_DIR.mkdir(parents=True, exist_ok=True)
LOGS_DIR = DATA_DIR / "logs"
LOGS_DIR.mkdir(parents=True, exist_ok=True)
LOG_FILE = LOGS_DIR / "vayu.log"
CONFIG_DIR = Path(os.environ.get("VAYU_CONFIG_DIR") or (Path(__file__).resolve().parent.parent / "config"))

_SECRET_PATTERNS = [
    (re.compile(r"AIza[0-9A-Za-z\-_]{10,}"), "[REDACTED_GEMINI_KEY]"),
    (re.compile(r"sk-ant-[0-9A-Za-z\-_]{10,}"), "[REDACTED_CLAUDE_KEY]"),
    (re.compile(r"(?i)([?&]key=)[^&\s\"']+"), r"\1[REDACTED]"),
    (re.compile(r"(?i)\bkey=[^&\s\"']+"), "key=[REDACTED]"),
]


def scrub_secrets(text: str) -> str:
    safe = str(text or "")
    for pat, repl in _SECRET_PATTERNS:
        safe = pat.sub(repl, safe)
    return safe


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
        "default_persona": "default",
        "reconnect": {
            "max_attempts": 10,
            "base_delay_ms": 1000,
            "max_delay_ms": 15000,
            "session_renew_sec": 540,
        },
        "canvas": {
            "target_fps": 60,
            "min_fps_before_step_down": 45,
            "weak_ram_gb": 8,
            "weak_cores": 4,
            "budgets": {"low": 90, "balanced": 180, "high": 280},
        },
        "voice_auth": {
            "default_strictness": 0.70,
            "min_samples": 3,
            "pin_unlock_minutes": 15,
            "reject_cooldown_sec": 8,
        },
        "models": {
            "gemini_text": "gemini-2.5-flash",
            "gemini_live": "models/gemini-2.5-flash-native-audio-preview-12-2025",
            "claude_text": "claude-sonnet-5-5",
            "vad_url": "https://raw.githubusercontent.com/snakers4/silero-vad/master/src/silero_vad/data/silero_vad.onnx",
            "speaker_url": "https://github.com/resemble-ai/Resemblyzer/raw/master/resemblyzer/pretrained.pt",
        },
    }
    return load_json_file(CONFIG_DIR / "app.json", defaults)


def save_model_config(updates: Dict[str, str]) -> Dict[str, Any]:
    cfg_path = CONFIG_DIR / "app.json"
    cfg = load_app_config()
    models = dict(cfg.get("models") or {})
    for key in ("gemini_text", "gemini_live", "claude_text"):
        val = str(updates.get(key) or "").strip()
        if val:
            models[key] = val
    cfg["models"] = models
    try:
        cfg_path.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
    except Exception as exc:
        log_event("config", f"Could not persist app.json models: {exc}")
    return cfg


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
    models = cfg.get("models", {})
    defaults: Dict[str, Any] = {
        "brain": cfg.get("default_brain", "auto"),
        "default_persona": cfg.get("default_persona", "default"),
        "onboarding_done": False,
        "onboarding_step": 1,
        "language": "hinglish",
        "confirm_irreversible": bool(cfg.get("full_access", {}).get("confirm_irreversible", True)),
        "remember_full_access": False,
        "second_factor_required": True,
        "voice_strictness": float(cfg.get("voice_auth", {}).get("default_strictness", 0.70)),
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
        "gemini_text_model": str(models.get("gemini_text", "gemini-2.5-flash")),
        "gemini_live_model": str(models.get("gemini_live", "models/gemini-2.5-flash-native-audio-preview-12-2025")),
        "claude_text_model": str(models.get("claude_text", "claude-sonnet-5-5")),
    }
    return load_json_file(SETTINGS_PATH, defaults)


def save_settings(settings: Dict[str, Any]) -> None:
    # Settings only stores non-secret preferences; keys, voice embeddings & PIN hash live in Electron safeStorage.
    lang = str(settings.get("language", "hinglish")).lower()
    clean = {
        "brain": settings.get("brain", "auto"),
        "default_persona": settings.get("default_persona", "default"),
        "onboarding_done": bool(settings.get("onboarding_done", False)),
        "onboarding_step": max(1, min(14, int(settings.get("onboarding_step", 1)))),
        "language": "en" if lang == "en" else "hinglish",
        "confirm_irreversible": bool(settings.get("confirm_irreversible", True)),
        "remember_full_access": bool(settings.get("remember_full_access", False)),
        "second_factor_required": bool(settings.get("second_factor_required", True)),
        "voice_strictness": max(0.5, min(0.95, float(settings.get("voice_strictness", 0.70)))),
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
        "gemini_text_model": str(settings.get("gemini_text_model", "gemini-2.5-flash")).strip()[:120],
        "gemini_live_model": str(settings.get("gemini_live_model", "models/gemini-2.5-flash-native-audio-preview-12-2025")).strip()[:160],
        "claude_text_model": str(settings.get("claude_text_model", "claude-sonnet-5-5")).strip()[:120],
    }
    SETTINGS_PATH.write_text(json.dumps(clean, indent=2), encoding="utf-8")


def log_event(label: str, detail: str, level: str = "INFO") -> str:
    ts = time.strftime("%Y-%m-%d %H:%M:%S")
    safe = scrub_secrets(detail)[:1200]
    line = f"[{ts}] [{level}] [{label}] {safe}"
    try:
        with LOG_FILE.open("a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass
    return line


def log_crash(label: str, detail: str) -> str:
    return log_event(label, detail, level="ERROR")


def read_recent_logs(limit: int = 80) -> List[str]:
    if not LOG_FILE.exists():
        return []
    try:
        lines = LOG_FILE.read_text(encoding="utf-8", errors="replace").splitlines()
        return lines[-limit:]
    except Exception:
        return []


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
