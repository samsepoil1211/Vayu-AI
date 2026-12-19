from datetime import datetime
import json
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import psutil

from security import DATA_DIR, load_app_config

MEMORY_DIR = DATA_DIR / "memory"
MEMORY_DIR.mkdir(parents=True, exist_ok=True)
OWNER_MEMORY_PATH = MEMORY_DIR / "owner_memory.json"

VALID_BUCKETS = ("pending_tasks", "commitments", "yesterday_work", "upcoming_plans")


def _safe_persona_id(persona_id: str) -> str:
    clean = "".join(ch for ch in persona_id.lower() if ch.isalnum() or ch in ("_", "-"))
    return clean or "default"


def _learned_path(persona_id: str) -> Path:
    return MEMORY_DIR / f"{_safe_persona_id(persona_id)}.learned.json"


def _memory_limits() -> Tuple[int, int]:
    mem_cfg = load_app_config().get("memory", {})
    max_items = max(5, min(200, int(mem_cfg.get("max_learned_per_persona", 30))))
    max_chars = max(300, min(12000, int(mem_cfg.get("max_learned_chars", 2400))))
    return max_items, max_chars


def load_learned(persona_id: str) -> List[str]:
    """Loads the separate, bounded learned layer for a persona (never touches /personas/*.json)."""
    fp = _learned_path(persona_id)
    if not fp.exists():
        return []
    try:
        data = json.loads(fp.read_text(encoding="utf-8"))
        if isinstance(data, list):
            return [str(x).strip() for x in data if str(x).strip()]
    except Exception:
        pass
    return []


def append_learned(persona_id: str, note: str) -> List[str]:
    """Appends a short learned preference/note and enforces count + character caps by pruning oldest."""
    clean = " ".join(str(note or "").split()).strip()[:240]
    if not clean:
        return load_learned(persona_id)

    max_items, max_chars = _memory_limits()
    notes = [n for n in load_learned(persona_id) if n.lower() != clean.lower()]
    notes.append(clean)

    while len(notes) > max_items:
        notes.pop(0)
    while len(notes) > 1 and sum(len(n) for n in notes) > max_chars:
        notes.pop(0)

    _learned_path(persona_id).write_text(json.dumps(notes, ensure_ascii=False, indent=2), encoding="utf-8")
    return notes


def clear_learned(persona_id: str) -> None:
    fp = _learned_path(persona_id)
    if fp.exists():
        fp.unlink(missing_ok=True)


def _empty_owner_memory() -> Dict[str, List[str]]:
    return {b: [] for b in VALID_BUCKETS}


def load_owner_memory() -> Dict[str, List[str]]:
    base = _empty_owner_memory()
    if not OWNER_MEMORY_PATH.exists():
        return base
    try:
        raw = json.loads(OWNER_MEMORY_PATH.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            for b in VALID_BUCKETS:
                vals = raw.get(b, [])
                if isinstance(vals, list):
                    base[b] = [str(v).strip()[:200] for v in vals if str(v).strip()][-25:]
    except Exception:
        pass
    return base


def save_owner_memory(mem: Dict[str, List[str]]) -> Dict[str, List[str]]:
    clean = _empty_owner_memory()
    for b in VALID_BUCKETS:
        vals = mem.get(b, [])
        if isinstance(vals, list):
            clean[b] = [str(v).strip()[:200] for v in vals if str(v).strip()][-25:]
    OWNER_MEMORY_PATH.write_text(json.dumps(clean, ensure_ascii=False, indent=2), encoding="utf-8")
    return clean


def add_memory_item(bucket: str, text: str) -> Dict[str, List[str]]:
    if bucket not in VALID_BUCKETS:
        return load_owner_memory()
    item = " ".join(str(text or "").split()).strip()[:200]
    if not item:
        return load_owner_memory()
    mem = load_owner_memory()
    mem[bucket] = [x for x in mem[bucket] if x.lower() != item.lower()]
    mem[bucket].append(item)
    return save_owner_memory(mem)


def remove_memory_item(bucket: str, idx: int) -> Dict[str, List[str]]:
    if bucket not in VALID_BUCKETS:
        return load_owner_memory()
    mem = load_owner_memory()
    if 0 <= idx < len(mem[bucket]):
        mem[bucket].pop(idx)
    return save_owner_memory(mem)


def format_owner_memory_context(mem: Dict[str, List[str]], owner_name: str = "") -> str:
    lines: List[str] = []
    if owner_name.strip():
        lines.append(f"Owner name: {owner_name.strip()}")
    labels = {
        "pending_tasks": "Pending tasks",
        "commitments": "Things owner said they'd do",
        "yesterday_work": "Yesterday's work",
        "upcoming_plans": "Upcoming plans",
    }
    for b in VALID_BUCKETS:
        items = mem.get(b) or []
        if items:
            lines.append(f"{labels[b]}: " + "; ".join(items[-5:]))
    return "\n".join(lines)


def time_of_day_label(now: Optional[datetime] = None) -> str:
    hour = (now or datetime.now()).hour
    if 5 <= hour < 12:
        return "morning"
    if 12 <= hour < 17:
        return "afternoon"
    if 17 <= hour < 22:
        return "evening"
    return "late night"


def _parse_hhmm(value: str, fallback: Tuple[int, int]) -> Tuple[int, int]:
    try:
        parts = str(value).strip().split(":")
        h = int(parts[0])
        m = int(parts[1]) if len(parts) > 1 else 0
        if 0 <= h <= 23 and 0 <= m <= 59:
            return h, m
    except Exception:
        pass
    return fallback


def is_in_quiet_hours(start_hhmm: str, end_hhmm: str, now: Optional[datetime] = None) -> bool:
    cur = now or datetime.now()
    sh, sm = _parse_hhmm(start_hhmm, (22, 0))
    eh, em = _parse_hhmm(end_hhmm, (8, 0))
    cur_m = cur.hour * 60 + cur.minute
    start_m = sh * 60 + sm
    end_m = eh * 60 + em
    if start_m == end_m:
        return False
    if start_m < end_m:
        return start_m <= cur_m < end_m
    return cur_m >= start_m or cur_m < end_m


def is_in_call(call_processes: Optional[List[str]] = None) -> bool:
    targets = {
        p.lower()
        for p in (
            call_processes
            or load_app_config().get("followups", {}).get(
                "call_processes",
                ["zoom.exe", "teams.exe", "ms-teams.exe", "slack.exe", "discord.exe", "webex.exe", "skype.exe"],
            )
        )
    }
    try:
        for proc in psutil.process_iter(["name"]):
            name = (proc.info.get("name") or "").lower()
            if name in targets:
                return True
    except Exception:
        pass
    return False


def is_stop_followup_phrase(text: str) -> bool:
    low = " ".join((text or "").lower().split())
    return any(p in low for p in ("abhi nahi", "aaj mat puchna", "stop check-in", "stop checkin", "leave me alone today"))


def can_send_checkin(
    settings: Dict[str, Any],
    count_today: int,
    muted_date: str,
    now: Optional[datetime] = None,
    in_call: Optional[bool] = None,
) -> Tuple[bool, str]:
    cur = now or datetime.now()
    today_str = cur.strftime("%Y-%m-%d")

    if not settings.get("followups_enabled", True):
        return False, "followups_disabled"
    if settings.get("dnd_enabled", False):
        return False, "dnd_enabled"
    if muted_date == today_str:
        return False, "muted_today"

    max_per_day = max(0, int(settings.get("max_checkins_per_day", 3)))
    if count_today >= max_per_day:
        return False, "max_per_day_reached"

    if is_in_quiet_hours(str(settings.get("quiet_start", "22:00")), str(settings.get("quiet_end", "08:00")), cur):
        return False, "quiet_hours"

    busy = is_in_call() if in_call is None else in_call
    if busy:
        return False, "user_in_call"

    return True, "ok"


def build_greeting_prompt(
    persona: Dict[str, Any],
    owner_name: str,
    mem: Dict[str, List[str]],
    reason: str = "startup",
) -> str:
    tod = time_of_day_label()
    who = owner_name.strip() or "the owner"
    ctx = format_owner_memory_context(mem, owner_name=owner_name)
    if reason == "idle":
        lead = f"The owner ({who}) came back after being idle for a while during the {tod}."
    elif reason == "checkin":
        lead = f"Do a gentle, optional {tod} check-in with {who}."
    else:
        lead = f"The app just started in the {tod}. Greet {who}."

    mem_hint = (
        f" Naturally weave in at most ONE relevant memory item (do NOT read it like a checklist):\n{ctx}"
        if ctx
        else " Ask casually how they are and what's planned today."
    )
    return (
        f"({lead} Stay strictly in character as {persona.get('name', 'Assistant')}. "
        f"Use natural Hinglish, 1-2 short warm human sentences, fresh wording every time — never robotic."
        f"{mem_hint})"
    )
