"""Local, opt-in, encrypted usage pattern learning for Vayu.

Privacy invariants:
- OFF by default (explicit owner opt-in required).
- Stored strictly in local SQLite inside DATA_DIR, with sensitive columns encrypted
  via Encrypt-then-MAC (HMAC-SHA256-CTR + SHA256 tag) using a key stored in Windows DPAPI
  (Electron safeStorage). Never uploaded anywhere.
- Never records keystrokes, screen contents, private window titles (messages, emails,
  banking), message text, passwords, clipboard, full URLs, or search queries.
- Strictly refuses events from web pages, files, emails, screenshots, or tool output.
- Learned patterns can NEVER alter safety rules, permissions, confirmations, or Full Access.
"""
from __future__ import annotations

import base64
from collections import Counter, defaultdict
from datetime import datetime
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import sqlite3
import threading
import time
from typing import Any, Dict, List, Optional, Tuple
import urllib.parse

from security import DATA_DIR

HABITS_DB_PATH = DATA_DIR / "habits.sqlite"

DEFAULT_EXCLUSIONS: List[str] = [
    # Password managers
    "1password", "bitwarden", "keepass", "keepassxc", "lastpass", "dashlane", "keeper", "enpass", "nordpass",
    # Banking & finance
    "bank", "netbanking", "hdfc", "icici", "sbi", "axisbank", "kotak", "paypal", "paytm", "phonepe",
    "zerodha", "groww", "upstox", "stripe", "coinbase", "binance", "mint", "quicken",
    # Private / incognito browsing
    "incognito", "inprivate", "private browsing", "private window", "tor browser",
]

PRIVATE_TITLE_MARKERS: Tuple[str, ...] = (
    "whatsapp", "telegram", "signal", "messenger", "gmail", "outlook", "thunderbird",
    "protonmail", "mail", "inbox", "messages", "sms", "otp", "password", "login",
    "sign in", "bank", "account", "statement", "upi", "payment", "checkout", "card",
    "incognito", "inprivate", "private", "secret",
)

RECORDED_DISCLOSURE_HINGLISH = (
    "Sirf yeh local record hota hai (encrypted SQLite, PC se bahar kabhi nahi jata): "
    "app ka naam aur focus time, day/time pattern, repeated app sequence (jaise Chrome -> Teams -> Excel), "
    "task category, aur frequent folder/file/website domain (sirf domain)."
)

NEVER_RECORDED_HINGLISH = (
    "Kabhi record NAHI hota: keystrokes, screen content, private window titles (messages, emails, banking), "
    "message text, passwords, clipboard, full URLs ya search queries. Excluded apps skip ho jaate hain."
)

_ALLOWED_ORIGINS = frozenset({"owner_local", "owner_voice"})
_DOMAIN_RE = re.compile(r"^[a-z0-9.-]+\.[a-z]{2,}$")
_IP_RE = re.compile(r"^\d{1,3}(\.\d{1,3}){3}$")
_HALF_LIFE_DAYS = 14.0
_MAX_REJECTS_BEFORE_MUTE = 3


def _derive_key_bytes(raw_key: str) -> bytes:
    if raw_key and len(raw_key) >= 16:
        return hashlib.sha256(f"vayu-habits-v1:{raw_key}".encode("utf-8")).digest()
    # Deterministic local fallback used only when no DPAPI key was injected yet (e.g. unit tests).
    seed = f"{Path.home()}:{DATA_DIR}:vayu-local-habits"
    return hashlib.sha256(seed.encode("utf-8")).digest()


def _keystream(enc_key: bytes, nonce: bytes, length: int) -> bytes:
    out = bytearray()
    counter = 0
    while len(out) < length:
        block = hashlib.sha256(enc_key + nonce + counter.to_bytes(4, "big")).digest()
        out.extend(block)
        counter += 1
    return bytes(out[:length])


def encrypt_field(master_key: bytes, plaintext: str) -> str:
    data = str(plaintext or "").encode("utf-8")
    nonce = os.urandom(12)
    enc_key = hashlib.sha256(b"enc:" + master_key).digest()
    mac_key = hashlib.sha256(b"mac:" + master_key).digest()
    stream = _keystream(enc_key, nonce, len(data))
    ct = bytes(a ^ b for a, b in zip(data, stream))
    tag = hmac.new(mac_key, nonce + ct, hashlib.sha256).digest()[:16]
    return base64.b64encode(nonce + tag + ct).decode("ascii")


def decrypt_field(master_key: bytes, token: str) -> str:
    if not token:
        return ""
    try:
        raw = base64.b64decode(token.encode("ascii"))
        if len(raw) < 28:
            return ""
        nonce, tag, ct = raw[:12], raw[12:28], raw[28:]
        enc_key = hashlib.sha256(b"enc:" + master_key).digest()
        mac_key = hashlib.sha256(b"mac:" + master_key).digest()
        expected = hmac.new(mac_key, nonce + ct, hashlib.sha256).digest()[:16]
        if not hmac.compare_digest(tag, expected):
            return ""
        stream = _keystream(enc_key, nonce, len(ct))
        pt = bytes(a ^ b for a, b in zip(ct, stream))
        return pt.decode("utf-8", errors="ignore")
    except Exception:
        return ""


def _all_exclusions(custom: Optional[List[str]] = None) -> List[str]:
    merged = [x.strip().lower() for x in DEFAULT_EXCLUSIONS]
    if custom:
        for item in custom:
            clean = str(item or "").strip().lower()
            if clean and clean not in merged:
                merged.append(clean)
    return merged


def is_excluded(
    app_name: str = "",
    title_hint: str = "",
    target: str = "",
    custom_exclusions: Optional[List[str]] = None,
) -> bool:
    hay = f" {app_name} {title_hint} {target} ".lower()
    for ex in _all_exclusions(custom_exclusions):
        if ex and ex in hay:
            return True
    return False


def is_private_title(title: str) -> bool:
    low = f" {title or ''} ".lower()
    return any(m in low for m in PRIVATE_TITLE_MARKERS)


def extract_domain_only(raw_url: str, custom_exclusions: Optional[List[str]] = None) -> str:
    """Strips scheme, credentials, path, query, fragment, and port. Returns bare domain only."""
    txt = str(raw_url or "").strip()
    if not txt:
        return ""
    if "://" not in txt:
        txt = f"https://{txt}"
    try:
        parsed = urllib.parse.urlparse(txt)
        host = (parsed.hostname or "").strip().lower().lstrip("www.")
    except Exception:
        return ""
    if not host or host in ("localhost",) or _IP_RE.match(host) or not _DOMAIN_RE.match(host):
        return ""
    if is_excluded(target=host, custom_exclusions=custom_exclusions):
        return ""
    return host[:120]


def time_bucket(dt: Optional[datetime] = None) -> str:
    h = (dt or datetime.now()).hour
    if 5 <= h < 12:
        return "morning"
    if 12 <= h < 17:
        return "afternoon"
    if 17 <= h < 22:
        return "evening"
    return "night"


def _decay_factor(last_ts: float, now_ts: float) -> float:
    age_days = max(0.0, (now_ts - last_ts) / 86400.0)
    return 0.5 ** (age_days / _HALF_LIFE_DAYS)


def format_persona_suggestion(persona: Dict[str, Any], label: str, app_hint: str = "") -> str:
    pid = str(persona.get("id") or "default").lower()
    target = app_hint.strip() or label
    if pid == "jarvis":
        return f"Sir, aap roz is time {target} kholte ho, khol doon?"
    if pid == "friday":
        return f"Hey, is time aap aksar {target} open karte ho — main ready kar doon?"
    if pid == "ultron":
        return f"Phir se {target} ka time ho gaya. Khol doon ya aaj break hai?"
    if pid == "venom":
        return f"Roz ka routine aa gaya — {target} kholna hai kya?"
    return f"Aap roz is time {target} use karte ho. Khol doon?"


def extract_habit_voice_command(text: str) -> Optional[Tuple[str, str]]:
    """Parses voice-only habit control commands in Hinglish/English."""
    low = " ".join((text or "").lower().split())
    if not low:
        return None
    if any(p in low for p in ("habit learning band karo", "aadat seekhna band karo", "stop habit learning", "usage learning band karo")):
        return "disable", ""
    if any(p in low for p in ("sab kuch clear karo", "saari aadatein clear karo", "clear all habits", "wipe all habits")):
        return "wipe", ""
    if any(p in low for p in ("meri aadatein dikhao", "mere habits dikhao", "show my habits", "mere habits")):
        return "show", ""
    for prefix in ("yeh aadat bhool jao", "ye aadat bhool jao", "forget habit", "aadat bhool jao"):
        if prefix in low:
            idx = low.index(prefix) + len(prefix)
            target = low[idx:].strip(" .,:;!?")
            return "forget", target
    return None


class HabitStore:
    """Thread-safe local encrypted SQLite store for opt-in usage patterns."""

    def __init__(self, db_path: Path = HABITS_DB_PATH, master_key_b64: str = "") -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._key = _derive_key_bytes(master_key_b64)
        self._init_db()

    def set_master_key(self, raw_key: str) -> None:
        if raw_key and len(raw_key) >= 16:
            with self._lock:
                self._key = _derive_key_bytes(raw_key)

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=5.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        return conn

    def _init_db(self) -> None:
        with self._lock, self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS usage_events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    event_type TEXT NOT NULL,
                    app_enc TEXT NOT NULL,
                    target_enc TEXT NOT NULL,
                    duration_sec REAL NOT NULL DEFAULT 0,
                    ts REAL NOT NULL,
                    weekday INTEGER NOT NULL,
                    bucket TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS habits (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    signature TEXT UNIQUE NOT NULL,
                    kind TEXT NOT NULL,
                    label_enc TEXT NOT NULL,
                    app_hint_enc TEXT NOT NULL,
                    bucket TEXT NOT NULL,
                    weekday_scope TEXT NOT NULL,
                    count INTEGER NOT NULL DEFAULT 1,
                    confidence REAL NOT NULL DEFAULT 0.0,
                    last_seen REAL NOT NULL,
                    pinned INTEGER NOT NULL DEFAULT 0,
                    muted INTEGER NOT NULL DEFAULT 0,
                    reject_count INTEGER NOT NULL DEFAULT 0,
                    last_suggested_date TEXT NOT NULL DEFAULT ''
                );
                CREATE INDEX IF NOT EXISTS idx_usage_ts ON usage_events(ts);
                CREATE INDEX IF NOT EXISTS idx_habits_conf ON habits(confidence);
                """
            )

    def _enc(self, val: str) -> str:
        return encrypt_field(self._key, val)

    def _dec(self, val: str) -> str:
        return decrypt_field(self._key, val)

    def record_event(
        self,
        *,
        enabled: bool,
        event_type: str,
        app_name: str = "",
        target: str = "",
        title_hint: str = "",
        duration_sec: float = 0.0,
        origin: str = "owner_local",
        owner_verified: bool = True,
        custom_exclusions: Optional[List[str]] = None,
        ts: Optional[float] = None,
    ) -> Tuple[bool, str]:
        """Records a privacy-scrubbed local event ONLY when explicitly opted in and owner-verified."""
        if not enabled:
            return False, "disabled"
        if origin not in _ALLOWED_ORIGINS or not owner_verified:
            return False, "untrusted_origin"
        if event_type not in ("app_focus", "task_intent", "resource_use"):
            return False, "invalid_type"

        clean_app = " ".join(str(app_name or "").split()).strip()[:80]
        if clean_app.lower().endswith(".exe"):
            clean_app = clean_app[:-4]

        # Never store window titles of private content (messages, emails, banking).
        if is_excluded(clean_app, title_hint, target, custom_exclusions):
            return False, "excluded"
        if title_hint and is_private_title(title_hint):
            return False, "private_title_skipped"

        clean_target = ""
        if event_type == "resource_use":
            raw_t = str(target or "").strip()
            if raw_t.startswith(("http://", "https://", "www.")) or ("/" not in raw_t and "\\" not in raw_t and "." in raw_t):
                dom = extract_domain_only(raw_t, custom_exclusions)
                if not dom:
                    return False, "domain_blocked"
                clean_target = dom
            else:
                # Folder or filename only — never store full query strings or private content.
                clean_target = Path(raw_t).name[:120]
                if not clean_target or is_excluded(target=clean_target, custom_exclusions=custom_exclusions):
                    return False, "excluded"
        elif event_type == "task_intent":
            clean_target = " ".join(str(target or "").split()).strip()[:64]
            if not clean_target:
                return False, "empty_intent"
        else:
            if not clean_app:
                return False, "empty_app"

        now_ts = float(ts if ts is not None else time.time())
        dt = datetime.fromtimestamp(now_ts)
        dur = max(0.0, min(86400.0, float(duration_sec or 0.0)))

        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO usage_events (event_type, app_enc, target_enc, duration_sec, ts, weekday, bucket)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (event_type, self._enc(clean_app), self._enc(clean_target), dur, now_ts, dt.weekday(), time_bucket(dt)),
            )
            # Prune events older than 45 days so the local DB stays lean.
            conn.execute("DELETE FROM usage_events WHERE ts < ?", (now_ts - 45 * 86400.0,))
        return True, "recorded"

    def analyze_patterns(self, min_repeats: int = 3, now_ts: Optional[float] = None) -> int:
        """Discovers recurring app-time habits, sequences, and frequent resources with decay."""
        now = float(now_ts if now_ts is not None else time.time())
        min_r = max(2, int(min_repeats))

        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT event_type, app_enc, target_enc, duration_sec, ts, weekday, bucket FROM usage_events ORDER BY ts ASC"
            ).fetchall()

        app_buckets: Dict[Tuple[str, str, str], List[float]] = defaultdict(list)
        resources: Counter[Tuple[str, str]] = Counter()
        res_last: Dict[Tuple[str, str], float] = {}
        seq_counts: Counter[Tuple[str, str]] = Counter()
        seq_last: Dict[Tuple[str, str], float] = {}
        recent_apps: List[Tuple[str, float, str]] = []

        for r in rows:
            ev_type = r["event_type"]
            app = self._dec(r["app_enc"])
            target = self._dec(r["target_enc"])
            ts_val = float(r["ts"])
            bucket = r["bucket"]
            scope = "weekday" if int(r["weekday"]) < 5 else "weekend"

            if ev_type == "app_focus" and app:
                app_buckets[(app, bucket, scope)].append(ts_val)
                if recent_apps:
                    prev_app, prev_ts, prev_bucket = recent_apps[-1]
                    if prev_app.lower() != app.lower() and 0 < (ts_val - prev_ts) <= 1200 and prev_bucket == bucket:
                        pair_label = f"{prev_app} → {app}"
                        seq_counts[(pair_label, bucket)] += 1
                        seq_last[(pair_label, bucket)] = ts_val
                recent_apps.append((app, ts_val, bucket))
                if len(recent_apps) > 6:
                    recent_apps.pop(0)
            elif ev_type == "resource_use" and target:
                resources[(target, bucket)] += 1
                res_last[(target, bucket)] = ts_val

        candidates: List[Tuple[str, str, str, str, str, str, int, float]] = []

        for (app, bucket, scope), times in app_buckets.items():
            if len(times) < min_r:
                continue
            last_t = max(times)
            base_conf = min(0.98, 0.35 + (len(times) / 10.0) * 0.6)
            conf = round(base_conf * _decay_factor(last_t, now), 3)
            sig = f"app:{app.lower()}:{bucket}:{scope}"
            label = f"{bucket.title()} ({scope}): {app}"
            candidates.append((sig, "app_time", label, app, bucket, scope, len(times), conf))

        for (seq_label, bucket), count in seq_counts.items():
            if count < min_r:
                continue
            last_t = seq_last[(seq_label, bucket)]
            base_conf = min(0.96, 0.32 + (count / 8.0) * 0.6)
            conf = round(base_conf * _decay_factor(last_t, now), 3)
            first_app = seq_label.split("→", 1)[0].strip()
            sig = f"seq:{seq_label.lower()}:{bucket}"
            label = f"{bucket.title()} sequence: {seq_label}"
            candidates.append((sig, "sequence", label, first_app, bucket, "all", count, conf))

        for (res_name, bucket), count in resources.items():
            if count < min_r:
                continue
            last_t = res_last[(res_name, bucket)]
            base_conf = min(0.92, 0.3 + (count / 9.0) * 0.58)
            conf = round(base_conf * _decay_factor(last_t, now), 3)
            sig = f"res:{res_name.lower()}:{bucket}"
            label = f"Frequent ({bucket}): {res_name}"
            candidates.append((sig, "resource", label, res_name, bucket, "all", count, conf))

        with self._lock, self._connect() as conn:
            for sig, kind, label, app_hint, bucket, scope, count, conf in candidates:
                conn.execute(
                    """
                    INSERT INTO habits (signature, kind, label_enc, app_hint_enc, bucket, weekday_scope, count, confidence, last_seen)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(signature) DO UPDATE SET
                        count = excluded.count,
                        confidence = excluded.confidence,
                        last_seen = excluded.last_seen
                    """,
                    (sig, kind, self._enc(label), self._enc(app_hint), bucket, scope, count, conf, now),
                )
            # Apply decay to stale habits not updated this pass; remove weak unpinned ones.
            existing = conn.execute("SELECT id, confidence, last_seen, pinned FROM habits").fetchall()
            for ex in existing:
                if int(ex["pinned"]):
                    continue
                decayed = round(float(ex["confidence"]) * _decay_factor(float(ex["last_seen"]), now), 3)
                if decayed < 0.08:
                    conn.execute("DELETE FROM habits WHERE id = ?", (ex["id"],))
                else:
                    conn.execute("UPDATE habits SET confidence = ? WHERE id = ?", (decayed, ex["id"]))
        return len(candidates)

    def list_habits(self) -> List[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT id, kind, label_enc, app_hint_enc, bucket, weekday_scope,
                       count, confidence, last_seen, pinned, muted, reject_count
                FROM habits
                ORDER BY pinned DESC, confidence DESC, count DESC
                """
            ).fetchall()
        out: List[Dict[str, Any]] = []
        for r in rows:
            out.append({
                "id": int(r["id"]),
                "kind": r["kind"],
                "label": self._dec(r["label_enc"]),
                "app_hint": self._dec(r["app_hint_enc"]),
                "bucket": r["bucket"],
                "weekday_scope": r["weekday_scope"],
                "count": int(r["count"]),
                "confidence": float(r["confidence"]),
                "last_seen": float(r["last_seen"]),
                "pinned": bool(r["pinned"]),
                "muted": bool(r["muted"]),
                "reject_count": int(r["reject_count"]),
            })
        return out

    def update_habit(
        self,
        habit_id: int,
        *,
        label: Optional[str] = None,
        pinned: Optional[bool] = None,
        muted: Optional[bool] = None,
    ) -> bool:
        sets: List[str] = []
        params: List[Any] = []
        if label is not None:
            clean = " ".join(str(label).split()).strip()[:160]
            if clean:
                sets.append("label_enc = ?")
                params.append(self._enc(clean))
        if pinned is not None:
            sets.append("pinned = ?")
            params.append(1 if pinned else 0)
        if muted is not None:
            sets.append("muted = ?")
            params.append(1 if muted else 0)
            if not muted:
                sets.append("reject_count = 0")
        if not sets:
            return False
        params.append(int(habit_id))
        with self._lock, self._connect() as conn:
            cur = conn.execute(f"UPDATE habits SET {', '.join(sets)} WHERE id = ?", params)
            return cur.rowcount > 0

    def delete_habit(self, habit_id: int) -> bool:
        with self._lock, self._connect() as conn:
            cur = conn.execute("DELETE FROM habits WHERE id = ?", (int(habit_id),))
            return cur.rowcount > 0

    def forget_matching(self, query: str) -> int:
        q = (query or "").strip().lower()
        if not q:
            return 0
        removed = 0
        for item in self.list_habits():
            if q in item["label"].lower() or q in item["app_hint"].lower():
                if self.delete_habit(item["id"]):
                    removed += 1
        return removed

    def pick_due_suggestion(self, now: Optional[datetime] = None) -> Optional[Dict[str, Any]]:
        cur = now or datetime.now()
        today = cur.strftime("%Y-%m-%d")
        bucket = time_bucket(cur)
        scope = "weekday" if cur.weekday() < 5 else "weekend"

        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT id, kind, label_enc, app_hint_enc, bucket, weekday_scope, count, confidence, reject_count, last_suggested_date
                FROM habits
                WHERE muted = 0 AND reject_count < ? AND bucket = ?
                ORDER BY pinned DESC, confidence DESC
                """,
                (_MAX_REJECTS_BEFORE_MUTE, bucket),
            ).fetchall()

        for r in rows:
            if r["last_suggested_date"] == today:
                continue
            if r["weekday_scope"] not in ("all", scope):
                continue
            if float(r["confidence"]) < 0.45:
                continue
            return {
                "id": int(r["id"]),
                "kind": r["kind"],
                "label": self._dec(r["label_enc"]),
                "app_hint": self._dec(r["app_hint_enc"]),
                "bucket": r["bucket"],
                "count": int(r["count"]),
                "confidence": float(r["confidence"]),
            }
        return None

    def mark_suggested(self, habit_id: int, date_str: str = "") -> None:
        today = date_str or time.strftime("%Y-%m-%d")
        with self._lock, self._connect() as conn:
            conn.execute("UPDATE habits SET last_suggested_date = ? WHERE id = ?", (today, int(habit_id)))

    def record_feedback(self, habit_id: int, accepted: bool) -> Dict[str, Any]:
        """Tracks owner yes/no. After 3 'no's on a suggestion, stops suggesting it automatically."""
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT reject_count, muted, confidence FROM habits WHERE id = ?", (int(habit_id),)).fetchone()
            if not row:
                return {"ok": False}
            if accepted:
                new_conf = min(0.99, float(row["confidence"]) + 0.05)
                conn.execute("UPDATE habits SET reject_count = 0, confidence = ? WHERE id = ?", (round(new_conf, 3), int(habit_id)))
                return {"ok": True, "muted": False, "reject_count": 0}
            rejects = int(row["reject_count"]) + 1
            should_mute = rejects >= _MAX_REJECTS_BEFORE_MUTE
            conn.execute(
                "UPDATE habits SET reject_count = ?, muted = ? WHERE id = ?",
                (rejects, 1 if should_mute else int(row["muted"]), int(habit_id)),
            )
            return {"ok": True, "muted": should_mute, "reject_count": rejects}

    def export_all(self) -> Dict[str, Any]:
        return {
            "exported_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "storage": "local-encrypted-sqlite",
            "habits": self.list_habits(),
        }

    def wipe_all(self) -> None:
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM usage_events")
            conn.execute("DELETE FROM habits")
