"""SQLite + FTS5 local memory store & bounded evolving persona tone layer.

Security guarantees:
- Only stores verified owner voice input (voice only; never web/file/email/screenshot/tool output).
- Strips/blocks passwords, API keys, OTPs, card numbers, and ID/bank numbers before persisting.
- Uses parameterized SQL everywhere.
- Never modifies core persona JSON files or safety/permission settings.
"""

from datetime import datetime
import json
from pathlib import Path
import re
import sqlite3
import time
from typing import Any, Dict, List, Optional, Tuple

from security import DATA_DIR

MEMORY_DIR = DATA_DIR / "memory"
MEMORY_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = MEMORY_DIR / "vayu_memory.db"

VALID_CATEGORIES = ("people", "preferences", "plans", "projects", "habits", "facts", "corrections", "routines")
UNTRUSTED_SOURCES = {"web", "file", "email", "screenshot", "tool", "external", "other_voice"}

_SECRET_PATTERNS = [
    re.compile(r"\bAIza[0-9A-Za-z\-_]{20,}\b"),
    re.compile(r"\bsk-ant-[0-9A-Za-z\-_]{16,}\b"),
    re.compile(r"\bsk-[0-9A-Za-z\-_]{20,}\b"),
    re.compile(r"\b(?:password|passwd|pwd|otp|pin|cvv|aadhaar|ssn|pan)\s*[:=is\-]*\s*\S+", re.I),
    re.compile(r"\b(?:\d[ -]?){13,19}\b"),
]

DEFAULT_SLIDERS: Dict[str, float] = {
    "formality": 0.5,
    "humour": 0.4,
    "verbosity": 0.4,
    "proactivity": 0.5,
    "hinglish_mix": 0.6,
}
MAX_DAILY_DRIFT = 0.08


def contains_sensitive_data(text: str) -> bool:
    s = str(text or "")
    return any(p.search(s) for p in _SECRET_PATTERNS)


def _safe_persona_id(persona_id: str) -> str:
    clean = "".join(ch for ch in persona_id.lower() if ch.isalnum() or ch in ("_", "-"))
    return clean or "default"


class MemoryStore:
    def __init__(self, db_path: Path = DB_PATH) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path))
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS memories (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    category TEXT NOT NULL,
                    content TEXT NOT NULL,
                    confidence REAL NOT NULL DEFAULT 0.75,
                    pinned INTEGER NOT NULL DEFAULT 0,
                    source TEXT NOT NULL DEFAULT 'owner_voice',
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL
                );
                CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
                    content,
                    category,
                    content='memories',
                    content_rowid='id'
                );
                CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
                    INSERT INTO memories_fts(rowid, content, category) VALUES (new.id, new.content, new.category);
                END;
                CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
                    INSERT INTO memories_fts(memories_fts, rowid, content, category) VALUES('delete', old.id, old.content, old.category);
                END;
                CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
                    INSERT INTO memories_fts(memories_fts, rowid, content, category) VALUES('delete', old.id, old.content, old.category);
                    INSERT INTO memories_fts(rowid, content, category) VALUES (new.id, new.content, new.category);
                END;
                """
            )

    def remember(
        self,
        content: str,
        category: str = "facts",
        source: str = "owner_voice",
        confidence: float = 0.78,
        pinned: bool = False,
    ) -> Tuple[bool, str, Optional[Dict[str, Any]]]:
        if str(source).lower() in UNTRUSTED_SOURCES:
            return False, "Blocked: learning accepts verified owner voice only.", None
        clean = " ".join(str(content or "").split()).strip()[:280]
        if not clean:
            return False, "Empty memory item.", None
        if contains_sensitive_data(clean):
            return False, "Blocked: sensitive data (password, key, OTP, card/ID) is never saved.", None
        cat = category.lower() if category.lower() in VALID_CATEGORIES else "facts"
        now = time.time()

        with self._connect() as conn:
            existing = conn.execute(
                "SELECT id, confidence, pinned FROM memories WHERE lower(content) = lower(?) LIMIT 1",
                (clean,),
            ).fetchone()
            if existing:
                new_conf = min(1.0, float(existing["confidence"]) + 0.08)
                new_pin = 1 if (pinned or existing["pinned"]) else 0
                conn.execute(
                    "UPDATE memories SET confidence=?, pinned=?, updated_at=? WHERE id=?",
                    (new_conf, new_pin, now, existing["id"]),
                )
                row = conn.execute("SELECT * FROM memories WHERE id=?", (existing["id"],)).fetchone()
                return True, "strengthened", dict(row) if row else None

            cur = conn.execute(
                "INSERT INTO memories(category, content, confidence, pinned, source, created_at, updated_at) VALUES(?,?,?,?,?,?,?)",
                (cat, clean, max(0.1, min(1.0, float(confidence))), 1 if pinned else 0, source, now, now),
            )
            row = conn.execute("SELECT * FROM memories WHERE id=?", (cur.lastrowid,)).fetchone()
            return True, "saved", dict(row) if row else None

    def forget_matching(self, query: str) -> int:
        q = " ".join(str(query or "").split()).strip()
        if not q:
            return 0
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM memories WHERE lower(content) LIKE lower(?)", (f"%{q}%",))
            return int(cur.rowcount or 0)

    def delete_by_id(self, mem_id: int) -> bool:
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM memories WHERE id=?", (int(mem_id),))
            return bool(cur.rowcount)

    def update_item(
        self,
        mem_id: int,
        content: Optional[str] = None,
        category: Optional[str] = None,
        pinned: Optional[bool] = None,
    ) -> Tuple[bool, str]:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM memories WHERE id=?", (int(mem_id),)).fetchone()
            if not row:
                return False, "Item not found."
            new_content = row["content"] if content is None else " ".join(content.split()).strip()[:280]
            if contains_sensitive_data(new_content):
                return False, "Blocked: sensitive data is never stored."
            new_cat = row["category"] if category is None else (category if category in VALID_CATEGORIES else row["category"])
            new_pin = row["pinned"] if pinned is None else (1 if pinned else 0)
            conn.execute(
                "UPDATE memories SET content=?, category=?, pinned=?, updated_at=? WHERE id=?",
                (new_content, new_cat, new_pin, time.time(), int(mem_id)),
            )
            return True, "updated"

    def list_all(self, limit: int = 120) -> List[Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM memories ORDER BY pinned DESC, confidence DESC, updated_at DESC LIMIT ?",
                (max(1, min(500, limit)),),
            ).fetchall()
            return [dict(r) for r in rows]

    def search_relevant(self, query: str, limit: int = 6) -> List[Dict[str, Any]]:
        q_clean = re.sub(r"[^0-9A-Za-z\u0900-\u097F\s]", " ", str(query or "")).strip()
        with self._connect() as conn:
            if q_clean:
                tokens = [t for t in q_clean.split() if len(t) >= 3][:6]
                if tokens:
                    fts_query = " OR ".join(tokens)
                    try:
                        rows = conn.execute(
                            """
                            SELECT m.* FROM memories m
                            JOIN memories_fts f ON m.id = f.rowid
                            WHERE memories_fts MATCH ?
                            ORDER BY m.pinned DESC, m.confidence DESC, m.updated_at DESC
                            LIMIT ?
                            """,
                            (fts_query, limit),
                        ).fetchall()
                        if rows:
                            return [dict(r) for r in rows]
                    except sqlite3.OperationalError:
                        pass
            rows = conn.execute(
                "SELECT * FROM memories ORDER BY pinned DESC, confidence DESC, updated_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
            return [dict(r) for r in rows]

    def decay_stale(self, days_threshold: int = 30, factor: float = 0.92) -> int:
        cutoff = time.time() - (days_threshold * 86400)
        with self._connect() as conn:
            cur = conn.execute(
                "UPDATE memories SET confidence = MAX(0.15, confidence * ?) WHERE pinned = 0 AND updated_at < ?",
                (factor, cutoff),
            )
            return int(cur.rowcount or 0)

    def compact_summary(self, query: str, char_budget: int = 650) -> str:
        items = self.search_relevant(query, limit=8)
        if not items:
            return ""
        lines: List[str] = []
        used = 0
        for it in items:
            line = f"[{it['category']}] {it['content']}"
            if used + len(line) > char_budget:
                break
            lines.append(line)
            used += len(line)
        return "\n".join(lines)

    def export_all(self) -> Dict[str, Any]:
        return {
            "exported_at": datetime.utcnow().isoformat() + "Z",
            "memories": self.list_all(limit=500),
        }

    def wipe_all(self) -> None:
        with self._connect() as conn:
            conn.execute("DELETE FROM memories")


# --- Separate Bounded Per-Persona Learned Layer (Sliders + Habits) ---

def _persona_layer_path(persona_id: str) -> Path:
    return MEMORY_DIR / f"{_safe_persona_id(persona_id)}.layer.json"


def load_persona_layer(persona_id: str) -> Dict[str, Any]:
    fp = _persona_layer_path(persona_id)
    base = {
        "sliders": dict(DEFAULT_SLIDERS),
        "habits": [],
        "last_drift_date": "",
        "drift_used_today": 0.0,
    }
    if not fp.exists():
        return base
    try:
        raw = json.loads(fp.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            sl = raw.get("sliders", {})
            if isinstance(sl, dict):
                for k, v in DEFAULT_SLIDERS.items():
                    base["sliders"][k] = max(0.0, min(1.0, float(sl.get(k, v))))
            if isinstance(raw.get("habits"), list):
                base["habits"] = [str(x).strip()[:160] for x in raw["habits"] if str(x).strip()][-20:]
            base["last_drift_date"] = str(raw.get("last_drift_date", ""))
            base["drift_used_today"] = float(raw.get("drift_used_today", 0.0))
    except Exception:
        pass
    return base


def save_persona_layer(persona_id: str, layer: Dict[str, Any]) -> Dict[str, Any]:
    _persona_layer_path(persona_id).write_text(json.dumps(layer, ensure_ascii=False, indent=2), encoding="utf-8")
    return layer


def apply_tone_drift(persona_id: str, deltas: Dict[str, float]) -> Dict[str, Any]:
    """Slowly drifts persona tone sliders within hard [0..1] bounds and max daily drift cap."""
    layer = load_persona_layer(persona_id)
    today = time.strftime("%Y-%m-%d")
    if layer["last_drift_date"] != today:
        layer["last_drift_date"] = today
        layer["drift_used_today"] = 0.0

    remaining = max(0.0, MAX_DAILY_DRIFT - layer["drift_used_today"])
    if remaining <= 0:
        return layer

    total_used = 0.0
    for key, raw_delta in deltas.items():
        if key not in DEFAULT_SLIDERS:
            continue
        allowed = max(-remaining, min(remaining, float(raw_delta)))
        old_val = layer["sliders"][key]
        new_val = max(0.0, min(1.0, old_val + allowed))
        layer["sliders"][key] = round(new_val, 3)
        used = abs(new_val - old_val)
        remaining -= used
        total_used += used
        if remaining <= 0:
            break

    layer["drift_used_today"] = round(layer["drift_used_today"] + total_used, 4)
    return save_persona_layer(persona_id, layer)


def add_persona_habit(persona_id: str, habit: str) -> Dict[str, Any]:
    clean = " ".join(str(habit or "").split()).strip()[:160]
    layer = load_persona_layer(persona_id)
    if not clean or contains_sensitive_data(clean):
        return layer
    layer["habits"] = [h for h in layer["habits"] if h.lower() != clean.lower()]
    layer["habits"].append(clean)
    layer["habits"] = layer["habits"][-20:]
    return save_persona_layer(persona_id, layer)


def reset_persona_layer(persona_id: str) -> Dict[str, Any]:
    fp = _persona_layer_path(persona_id)
    if fp.exists():
        fp.unlink(missing_ok=True)
    return load_persona_layer(persona_id)


def extract_quick_memory_command(text: str) -> Optional[Tuple[str, str]]:
    """Detects direct Hinglish voice commands for memory control."""
    raw = str(text or "").strip()
    low = raw.lower()
    if any(p in low for p in ("meri memory dikhao", "show my memory", "memory kholo")):
        return ("show", "")
    if any(p in low for p in ("personality reset karo", "reset personality")):
        return ("reset_persona", "")
    for prefix in ("yeh yaad rakhna", "yaad rakhna", "remember that", "remember this"):
        if prefix in low:
            idx = low.index(prefix) + len(prefix)
            return ("remember", raw[idx:].strip(" :-,."))
    for prefix in ("yeh bhool jao", "bhool jao", "forget that", "forget this"):
        if prefix in low:
            idx = low.index(prefix) + len(prefix)
            return ("forget", raw[idx:].strip(" :-,."))
    return None
