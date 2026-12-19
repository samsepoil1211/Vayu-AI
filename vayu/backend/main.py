import asyncio
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time
import traceback
import urllib.parse
import uuid
from typing import Any, Dict, List, Optional

import pyautogui
import websockets

from agent_engine import AgentTaskState, get_today_summary, log_agent_action, requires_ask_first
from brain import (
    DEFAULT_CLAUDE_TEXT,
    DEFAULT_GEMINI_LIVE,
    DEFAULT_GEMINI_TEXT,
    PROVIDER_LABELS,
    call_brain_with_fallback,
    connect_provider,
    test_provider_connection,
)
from elevated_helper import send_pipe_request
from habits import (
    DEFAULT_EXCLUSIONS,
    HabitStore,
    NEVER_RECORDED_HINGLISH,
    RECORDED_DISCLOSURE_HINGLISH,
    extract_habit_voice_command,
    format_persona_suggestion,
)
from learning import (
    MemoryStore,
    add_persona_habit,
    apply_tone_drift,
    extract_quick_memory_command,
    load_persona_layer,
    reset_persona_layer,
)
from live_gemini import GeminiLiveSession, build_system_prompt
from watchdog import build_self_snapshot
from memory import (
    VALID_BUCKETS,
    add_memory_item,
    append_learned,
    build_greeting_prompt,
    can_send_checkin,
    clear_learned,
    format_owner_memory_context,
    is_stop_followup_phrase,
    load_learned,
    load_owner_memory,
    remove_memory_item,
)
from security import (
    load_app_config,
    load_settings,
    log_crash,
    log_event,
    read_recent_logs,
    save_model_config,
    save_settings,
)
from system_scan import (
    check_windows_supported,
    detect_claude_cli,
    download_vad_model,
    is_vad_ready,
    run_system_scan,
)
from tools import (
    build_tool_registry,
    capture_screenshot_b64,
    execute_tool,
    get_display_brightness,
    list_window_titles,
    set_display_brightness,
)
from voice_auth import (
    build_owner_embedding,
    cosine_similarity,
    download_speaker_model,
    extract_embedding,
    get_embedding_backend_name,
    hash_pin,
    is_speaker_model_ready,
    verify_pin,
)

PORT = int(os.environ.get("VAYU_PORT", "8765"))
AUTH_TOKEN = os.environ.get("VAYU_TOKEN", "")
PERSONAS_DIR = Path(os.environ.get("VAYU_PERSONAS_DIR") or (Path(__file__).resolve().parent.parent / "personas"))
GEMINI_PREBUILT_VOICES = ["Aoede", "Kore", "Leda", "Zephyr", "Puck", "Charon", "Fenrir", "Orus"]


def load_personas() -> List[Dict[str, Any]]:
    loaded: List[Dict[str, Any]] = []
    if not PERSONAS_DIR.exists():
        return loaded
    for fp in sorted(PERSONAS_DIR.glob("*.json")):
        try:
            data = json.loads(fp.read_text(encoding="utf-8"))
            data.setdefault("id", fp.stem.lower())
            data.setdefault("aliases", [fp.stem.lower(), data.get("name", "").lower()])
            loaded.append(data)
        except Exception:
            continue
    return loaded


def find_persona(personas: List[Dict[str, Any]], query: str) -> Optional[Dict[str, Any]]:
    q = query.strip().lower()
    for p in personas:
        if q == p["id"].lower() or q == p.get("name", "").lower():
            return p
    for p in personas:
        aliases = [a.lower() for a in p.get("aliases", [])]
        if q in aliases or any(q in a or a in q for a in aliases if len(q) >= 3):
            return p
    return None


class VayuServer:
    def __init__(self) -> None:
        self.app_cfg = load_app_config()
        self.personas = load_personas()
        self.settings = load_settings()
        # Secrets live strictly in RAM, synced from Electron safeStorage over authenticated 127.0.0.1 WS.
        self.runtime_keys: Dict[str, str] = {"gemini_key": "", "claude_key": ""}
        self.owner_embedding: Optional[List[float]] = None
        self.owner_embedding_2: Optional[List[float]] = None
        self.pin_hash: str = ""
        self.pin_unlocked_until: float = 0.0
        self.last_reject_ts: float = 0.0
        self.mem_store = MemoryStore()
        self.habit_store = HabitStore()
        self.habit_suggest_date: str = time.strftime("%Y-%m-%d")
        self.habit_suggest_count_today: int = 0
        self._last_focus_app: str = ""
        self._last_focus_start: float = 0.0
        self._last_habit_mine_ts: float = 0.0
        self._habit_task: Optional[asyncio.Task] = None
        self.task_state = AgentTaskState()
        self.recent_errors: List[str] = []

        # Elevated helper named-pipe session (strictly user-activated via UAC once).
        self.elevated_pipe: str = ""
        self.elevated_token: str = ""
        self.full_access_state: str = "OFF"

        self.claude_cli_found = bool(detect_claude_cli())
        self.brain_states: Dict[str, Dict[str, Any]] = {
            "gemini": {"provider": "gemini", "state": "idle", "model": "", "live_model": "", "models": [], "live_models": [], "latency_ms": 0, "reason": "", "checked_at": ""},
            "claude": {"provider": "claude", "state": "idle", "model": "", "models": [], "latency_ms": 0, "reason": "", "checked_at": ""},
            "claude_code": {"provider": "claude_code", "state": "idle", "model": "", "models": [], "latency_ms": 0, "reason": "", "checked_at": ""},
        }
        self.tool_registry = build_tool_registry()
        self.active_persona = (
            find_persona(self.personas, self.settings.get("default_persona", self.app_cfg.get("default_persona", "jarvis")))
            or (self.personas[0] if self.personas else {"id": "default", "name": "Jarvis", "voice": "Charon", "system_prompt": "Helpful assistant.", "theme": {}})
        )
        self.client_ws: Optional[Any] = None
        self.live: Optional[GeminiLiveSession] = None
        self.pending_confirms: Dict[str, asyncio.Future] = {}
        self.scan_cache: Optional[Dict[str, Any]] = None
        self.chat_history: List[Dict[str, Any]] = []
        self._loop: Optional[asyncio.AbstractEventLoop] = None

        # Owner memory & gentle proactive check-in state.
        self.owner_memory: Dict[str, List[str]] = load_owner_memory()
        self.checkin_date: str = time.strftime("%Y-%m-%d")
        self.checkins_today: int = 0
        self.followups_muted_date: str = ""
        self.last_user_activity_ts: float = time.time()
        self.last_idle_greet_ts: float = 0.0
        self.startup_greet_done: bool = False
        self._checkin_task: Optional[asyncio.Task] = None

    def public_state(self) -> Dict[str, Any]:
        return {
            "brain": self.settings.get("brain", "auto"),
            "default_persona": self.settings.get("default_persona", "jarvis"),
            "onboarding_done": bool(self.settings.get("onboarding_done", False)),
            "onboarding_step": int(self.settings.get("onboarding_step", 1)),
            "language": str(self.settings.get("language", "hinglish")),
            "confirm_irreversible": bool(self.settings.get("confirm_irreversible", True)),
            "remember_full_access": bool(self.settings.get("remember_full_access", False)),
            "second_factor_required": bool(self.settings.get("second_factor_required", True)),
            "agent_max_steps": int(self.settings.get("agent_max_steps", 8)),
            "agent_max_seconds": int(self.settings.get("agent_max_seconds", 120)),
            "ask_first_private": bool(self.settings.get("ask_first_private", True)),
            "ask_first_send": bool(self.settings.get("ask_first_send", True)),
            "voice_strictness": float(self.settings.get("voice_strictness", 0.70)),
            "wake_word": self.app_cfg.get("wake_word", "vayu"),
            "has_gemini_key": bool(self.runtime_keys.get("gemini_key")),
            "has_claude_key": bool(self.runtime_keys.get("claude_key")),
            "has_voice_profile": bool(self.owner_embedding),
            "has_voice_profile_2": bool(self.owner_embedding_2),
            "voice_backend": get_embedding_backend_name(),
            "has_pin": bool(self.pin_hash),
            "pin_unlocked": time.time() < self.pin_unlocked_until,
            "full_access_on": bool(self.elevated_pipe and self.elevated_token),
            "full_access_state": self.full_access_state,
            "claude_cli_found": self.claude_cli_found,
            "vad_ready": is_vad_ready(),
            "speaker_model_ready": is_speaker_model_ready(),
            "brain_warm": bool(self.live and self.live.is_warm()),
            "brain_states": self.brain_states,
            "available_voices": GEMINI_PREBUILT_VOICES,
            "persona_voices": dict(self.settings.get("persona_voices") or {}),
            "models": {
                "gemini_text": str(self.app_cfg.get("models", {}).get("gemini_text", DEFAULT_GEMINI_TEXT)),
                "gemini_live": str(self.app_cfg.get("models", {}).get("gemini_live", f"models/{DEFAULT_GEMINI_LIVE}")),
                "claude_text": str(self.app_cfg.get("models", {}).get("claude_text", DEFAULT_CLAUDE_TEXT)),
            },
            "owner_name": str(self.settings.get("owner_name", "")),
            "followups_enabled": bool(self.settings.get("followups_enabled", True)),
            "max_checkins_per_day": int(self.settings.get("max_checkins_per_day", 3)),
            "quiet_start": str(self.settings.get("quiet_start", "22:00")),
            "quiet_end": str(self.settings.get("quiet_end", "08:00")),
            "dnd_enabled": bool(self.settings.get("dnd_enabled", False)),
            "followups_muted_today": self.followups_muted_date == time.strftime("%Y-%m-%d"),
            "checkins_today": self.checkins_today if self.checkin_date == time.strftime("%Y-%m-%d") else 0,
            "memory": self.owner_memory,
            "learned_count": len(load_learned(self.active_persona["id"])),
            "habit_learning_enabled": bool(self.settings.get("habit_learning_enabled", False)),
            "habit_auto_open": bool(self.settings.get("habit_auto_open", False)),
            "habit_max_suggestions_per_day": int(self.settings.get("habit_max_suggestions_per_day", 2)),
            "habit_min_repeats": int(self.settings.get("habit_min_repeats", 3)),
            "habit_exclusions": list(self.settings.get("habit_exclusions") or []),
            "habit_default_exclusions_count": len(DEFAULT_EXCLUSIONS),
            "habit_count": len(self.habit_store.list_habits()),
            "habit_suggestions_today": self.habit_suggest_count_today if self.habit_suggest_date == time.strftime("%Y-%m-%d") else 0,
            "habit_disclosure_recorded": RECORDED_DISCLOSURE_HINGLISH,
            "habit_disclosure_never": NEVER_RECORDED_HINGLISH,
            "tool_stats": {
                "active_count": self.tool_registry["active_count"],
                "configured_count": self.tool_registry["configured_count"],
                "excluded": self.tool_registry["excluded_tools"],
            },
        }

    async def send(self, payload: Dict[str, Any]) -> None:
        if self.client_ws:
            try:
                await self.client_ws.send(json.dumps(payload))
            except Exception:
                pass

    async def _set_full_access_status(self, label: str) -> None:
        self.full_access_state = label
        await self.send({"type": "full_access_status", "on": bool(self.elevated_pipe), "label": label})

    async def revoke_full_access(self) -> None:
        pipe, tok = self.elevated_pipe, self.elevated_token
        self.elevated_pipe = ""
        self.elevated_token = ""
        if pipe and tok:
            try:
                await asyncio.to_thread(send_pipe_request, pipe, tok, {"action": "revoke", "origin": "user"})
            except Exception:
                pass
        await self._set_full_access_status("OFF")
        await self.send({"type": "notice", "message": "Full access band kar diya gaya hai."})
        await self.send({"type": "settings_updated", "settings": self.public_state(), "message": "Full access revoked."})

    async def run_elevated_action(self, action: str, args: Dict[str, Any]) -> Dict[str, Any]:
        if not self.elevated_pipe or not self.elevated_token:
            return {"ok": False, "error": "Full access is OFF."}
        await self._set_full_access_status(f"Working: {action}")
        try:
            res = await asyncio.to_thread(
                send_pipe_request,
                self.elevated_pipe,
                self.elevated_token,
                {"action": action, "args": args, "origin": "user"},
            )
            return res
        finally:
            await self._set_full_access_status("ON (idle)" if self.elevated_pipe else "OFF")

    def _is_voice_authorized(self, pcm16_b64: str) -> tuple[bool, float, str]:
        if (not self.owner_embedding and not self.owner_embedding_2) or time.time() < self.pin_unlocked_until:
            return True, 1.0, ""
        emb = extract_embedding(pcm16_b64)
        if emb is None:
            return False, 0.0, "Voice model load nahi hua"
        sims: List[float] = []
        if self.owner_embedding:
            sims.append(cosine_similarity(emb, self.owner_embedding))
        if self.owner_embedding_2:
            sims.append(cosine_similarity(emb, self.owner_embedding_2))
        best = max(sims) if sims else 0.0
        if best <= 0.0:
            return False, 0.0, "Voice model load nahi hua"
        threshold = float(self.settings.get("voice_strictness", 0.70))
        return best >= threshold, round(best, 3), ""

    async def _handle_voice_rejection(self, sim: float, err_reason: str = "") -> None:
        if sim <= 0.0 or err_reason:
            detail = err_reason or "Voice model load nahi hua"
            log_event("voice_auth", f"Embedding error (sim={sim}): {detail} — PIN fallback required", level="ERROR")
            await self.send({"type": "voice_error", "similarity": 0.0, "message": f"{detail} — backup PIN use karo."})
            return
        log_agent_action("voice_auth", "blocked", f"Non-owner voice rejected (sim={sim})")
        log_event("voice_auth", f"Non-owner voice rejected (sim={sim})", level="WARN")
        cooldown = float(self.app_cfg.get("voice_auth", {}).get("reject_cooldown_sec", 8))
        now = time.time()
        if now - self.last_reject_ts >= cooldown:
            self.last_reject_ts = now
            msg = f"Yeh aawaz meri owner ki nahi hai (score={sim:.2f})."
            await self.send({"type": "voice_rejected", "similarity": sim, "message": msg})

    async def _emit_brain_status(self, provider: str, payload: Dict[str, Any]) -> None:
        st = {**self.brain_states.get(provider, {}), "provider": provider, **payload}
        self.brain_states[provider] = st
        await self.send({"type": "brain_status", **st})

    async def _connect_and_broadcast(self, provider: str, api_key: str = "") -> Dict[str, Any]:
        await self._emit_brain_status(provider, {"state": "connecting", "reason": ""})
        res = await asyncio.to_thread(connect_provider, provider, api_key)
        self.app_cfg = load_app_config()
        if res.get("ok"):
            await self._emit_brain_status(provider, {
                "state": "connected",
                "model": res.get("model", ""),
                "live_model": res.get("live_model", ""),
                "models": res.get("models", []),
                "live_models": res.get("live_models", []),
                "latency_ms": res.get("latency_ms", 0),
                "reason": "",
                "checked_at": res.get("checked_at", ""),
            })
            if provider == "gemini" and self.runtime_keys.get("gemini_key"):
                asyncio.create_task(self._reconnect_live(self.active_persona, greet=False))
        else:
            await self._emit_brain_status(provider, {
                "state": "failed",
                "model": "",
                "latency_ms": res.get("latency_ms", 0),
                "reason": res.get("reason", "Connection failed"),
                "checked_at": res.get("checked_at", ""),
            })
        await self.send({"type": "test_result", **res})
        return res

    def _self_snapshot(self) -> Dict[str, Any]:
        connected: List[str] = []
        if self.runtime_keys.get("gemini_key"):
            connected.append("gemini")
        if self.runtime_keys.get("claude_key"):
            connected.append("claude")
        if self.claude_cli_found:
            connected.append("claude_code")
        return build_self_snapshot(
            active_persona=self.active_persona,
            settings=self.settings,
            brain_connected=connected,
            brain_warm=bool(self.live and self.live.is_warm()),
            full_access_state=self.full_access_state,
            mic_mode="active",
            voice_locked=bool(self.owner_embedding or self.owner_embedding_2),
            active_tool_count=self.tool_registry["active_count"],
            installed_app_count=len((self.scan_cache or {}).get("installed_apps") or []),
            task_state=self.task_state.snapshot(),
            recent_errors=self.recent_errors,
        )

    async def request_confirmation(self, tool: str, args: Dict[str, Any], reason: str) -> bool:
        cid = uuid.uuid4().hex[:10]
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        self.pending_confirms[cid] = fut
        await self.send({"type": "confirm_request", "id": cid, "tool": tool, "args": args, "reason": reason})
        try:
            return bool(await asyncio.wait_for(fut, timeout=45))
        except asyncio.TimeoutError:
            return False
        finally:
            self.pending_confirms.pop(cid, None)

    def _prompt_context(self, query: str = "") -> Dict[str, Any]:
        layer = load_persona_layer(self.active_persona["id"])
        sliders = layer["sliders"]
        slider_note = (
            f"Tone layer (bounded): formality={sliders['formality']:.2f}, humour={sliders['humour']:.2f}, "
            f"verbosity={sliders['verbosity']:.2f}, proactivity={sliders['proactivity']:.2f}, "
            f"hinglish_mix={sliders['hinglish_mix']:.2f}."
        )
        learned_notes = list(load_learned(self.active_persona["id"])) + list(layer["habits"]) + [slider_note]
        fts_ctx = self.mem_store.compact_summary(query)
        owner_ctx = format_owner_memory_context(
            self.owner_memory,
            owner_name=str(self.settings.get("owner_name", "")),
        )
        combined = "\n".join(x for x in (owner_ctx, fts_ctx) if x.strip())
        return {
            "learned_notes": learned_notes[-30:],
            "owner_memory_ctx": combined,
        }

    def _roll_checkin_day(self) -> None:
        today = time.strftime("%Y-%m-%d")
        if self.checkin_date != today:
            self.checkin_date = today
            self.checkins_today = 0

    def _touch_activity(self) -> None:
        self.last_user_activity_ts = time.time()

    async def _mute_followups_today(self) -> None:
        self._roll_checkin_day()
        self.followups_muted_date = self.checkin_date
        await self.send({"type": "notice", "message": "Theek hai — aaj ke liye check-ins band kar diye."})
        await self.send({"type": "settings_updated", "settings": self.public_state(), "message": "Check-ins paused for today."})

    async def _deliver_proactive_greeting(self, reason: str) -> None:
        self._roll_checkin_day()
        ok, _ = can_send_checkin(
            self.settings,
            count_today=self.checkins_today,
            muted_date=self.followups_muted_date,
        )
        if not ok:
            return
        self.checkins_today += 1
        prompt = build_greeting_prompt(
            self.active_persona,
            owner_name=str(self.settings.get("owner_name", "")),
            mem=self.owner_memory,
            reason=reason,
        )
        if self.live and self.live.is_warm():
            await self.live.send_text(prompt)
        elif self.runtime_keys.get("gemini_key") or self.runtime_keys.get("claude_key") or self.claude_cli_found:
            try:
                ctx = self._prompt_context()
                reply, _, provider_used, _ = await asyncio.to_thread(
                    call_brain_with_fallback,
                    self.settings.get("brain", "auto"),
                    self.runtime_keys,
                    self.claude_cli_found,
                    build_system_prompt(self.active_persona, ctx["learned_notes"], ctx["owner_memory_ctx"]),
                    [{"role": "user", "text": prompt}],
                    [],
                    None,
                )
                if reply:
                    await self.send({
                        "type": "subtitle",
                        "role": "agent",
                        "text": reply,
                        "provider": provider_used,
                        "provider_label": PROVIDER_LABELS.get(provider_used, provider_used),
                    })
            except Exception:
                pass
        else:
            who = str(self.settings.get("owner_name", "")).strip()
            line = f"{self.active_persona.get('greeting', 'Online hoon.')}"
            if who:
                line = f"{who} — {line}"
            await self.send({"type": "subtitle", "role": "agent", "text": line})
        await self.send({"type": "settings_updated", "settings": self.public_state(), "message": ""})

    async def _checkin_scheduler_loop(self) -> None:
        fu = self.app_cfg.get("followups", {})
        interval_sec = max(120, int(fu.get("check_interval_minutes", 20)) * 60)
        idle_sec = max(300, int(fu.get("idle_greet_minutes", 45)) * 60)
        try:
            await asyncio.sleep(8)
            if not self.startup_greet_done and self.client_ws:
                self.startup_greet_done = True
                await self._deliver_proactive_greeting("startup")
            while self.client_ws is not None:
                await asyncio.sleep(interval_sec)
                if self.client_ws is None:
                    break
                idle_elapsed = time.time() - self.last_user_activity_ts
                if idle_elapsed >= idle_sec and (time.time() - self.last_idle_greet_ts) >= idle_sec:
                    self.last_idle_greet_ts = time.time()
                    await self._deliver_proactive_greeting("idle")
                else:
                    await self._deliver_proactive_greeting("checkin")
        except asyncio.CancelledError:
            return

    def _get_foreground_app_info(self) -> tuple[str, str]:
        if sys.platform != "win32":
            return "", ""
        try:
            import ctypes
            import psutil as _ps
            hwnd = ctypes.windll.user32.GetForegroundWindow()
            if not hwnd:
                return "", ""
            length = ctypes.windll.user32.GetWindowTextLengthW(hwnd)
            buf = ctypes.create_unicode_buffer(length + 1)
            ctypes.windll.user32.GetWindowTextW(hwnd, buf, length + 1)
            title = buf.value or ""
            pid = ctypes.c_ulong(0)
            ctypes.windll.user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            proc_name = _ps.Process(pid.value).name() if pid.value else ""
            return proc_name, title
        except Exception:
            return "", ""

    def _roll_habit_day(self) -> None:
        today = time.strftime("%Y-%m-%d")
        if self.habit_suggest_date != today:
            self.habit_suggest_date = today
            self.habit_suggest_count_today = 0

    async def _habit_tracker_loop(self) -> None:
        """Runs strictly when habit_learning_enabled is True; turning it off stops recording immediately."""
        try:
            while self.client_ws is not None:
                await asyncio.sleep(30)
                if not bool(self.settings.get("habit_learning_enabled", False)):
                    self._last_focus_app = ""
                    self._last_focus_start = 0.0
                    continue
                now_ts = time.time()
                app_name, win_title = await asyncio.to_thread(self._get_foreground_app_info)
                if app_name and app_name != self._last_focus_app:
                    if self._last_focus_app and self._last_focus_start > 0:
                        dur = now_ts - self._last_focus_start
                        if dur >= 10:
                            self.habit_store.record_event(
                                enabled=bool(self.settings.get("habit_learning_enabled", False)),
                                event_type="app_focus",
                                app_name=self._last_focus_app,
                                duration_sec=dur,
                                origin="owner_local",
                                owner_verified=True,
                                custom_exclusions=list(self.settings.get("habit_exclusions") or []),
                                ts=self._last_focus_start,
                            )
                    self._last_focus_app = app_name
                    self._last_focus_start = now_ts
                    # Record new focus start safely (window title passed only for privacy exclusion check, never stored).
                    if win_title:
                        self.habit_store.record_event(
                            enabled=bool(self.settings.get("habit_learning_enabled", False)),
                            event_type="app_focus",
                            app_name=app_name,
                            title_hint=win_title,
                            duration_sec=0,
                            origin="owner_local",
                            owner_verified=True,
                            custom_exclusions=list(self.settings.get("habit_exclusions") or []),
                            ts=now_ts,
                        )
                if now_ts - self._last_habit_mine_ts >= 900:
                    self._last_habit_mine_ts = now_ts
                    await asyncio.to_thread(
                        self.habit_store.analyze_patterns,
                        int(self.settings.get("habit_min_repeats", 3)),
                    )
                self._roll_habit_day()
                max_sug = max(0, int(self.settings.get("habit_max_suggestions_per_day", 2)))
                if self.habit_suggest_count_today < max_sug:
                    ok, _ = can_send_checkin(
                        {**self.settings, "followups_enabled": True, "max_checkins_per_day": max_sug},
                        count_today=self.habit_suggest_count_today,
                        muted_date=self.followups_muted_date,
                    )
                    if ok:
                        due = self.habit_store.pick_due_suggestion()
                        if due:
                            self.habit_suggest_count_today += 1
                            self.habit_store.mark_suggested(due["id"])
                            line = format_persona_suggestion(self.active_persona, due["label"], due.get("app_hint", ""))
                            if self.settings.get("habit_auto_open", False) and due["kind"] in ("app_time", "sequence") and due.get("app_hint"):
                                await execute_tool(
                                    "open_app",
                                    {"name": due["app_hint"]},
                                    self.request_confirmation,
                                    lambda n: self.switch_persona(n),
                                    confirm_tools=self.tool_registry["confirm_tools"],
                                    confirm_enabled=bool(self.settings.get("confirm_irreversible", True)),
                                )
                                line = f"{line} (Auto-open chalu hai, maine {due['app_hint']} khol diya.)"
                            await self.send({
                                "type": "habit_suggestion",
                                "habit": due,
                                "text": line,
                            })
                            await self.send({"type": "subtitle", "role": "agent", "text": line})
        except asyncio.CancelledError:
            return

    def _voice_for_persona(self, persona: Dict[str, Any]) -> str:
        overrides = self.settings.get("persona_voices") or {}
        pid = str(persona.get("id", "default"))
        chosen = str(overrides.get(pid) or persona.get("voice") or "Aoede")
        return chosen if chosen in GEMINI_PREBUILT_VOICES else str(persona.get("voice") or "Aoede")

    async def _reconnect_live(self, persona: Dict[str, Any], greet: bool, initial_text: str = "", voice_override: str = "") -> None:
        old = self.live
        self.live = None
        if old:
            await old.close()
        if self.runtime_keys.get("gemini_key"):
            verified_live = (
                self.brain_states.get("gemini", {}).get("live_model")
                or self.app_cfg.get("models", {}).get("gemini_live", "")
            )
            new_live = GeminiLiveSession(
                api_key=self.runtime_keys["gemini_key"],
                persona=persona,
                active_tools=self.tool_registry["active_tools"],
                on_event=self.send,
                on_tool_call=self.handle_live_tool,
                prompt_context_fn=self._prompt_context,
                live_model_override=verified_live,
                voice_override=voice_override or self._voice_for_persona(persona),
            )
            self.live = new_live
            await new_live.start(greet=greet and not initial_text)
            if initial_text:
                asyncio.create_task(self._send_after_warm(new_live, initial_text))

    async def _send_after_warm(self, session: GeminiLiveSession, text: str) -> None:
        for _ in range(25):
            if session.is_warm():
                await asyncio.sleep(0.25)
                await session.send_text(text)
                return
            await asyncio.sleep(0.2)

    async def switch_persona(
        self,
        name: str,
        reconnect_greet: bool = True,
        from_live_tool: bool = False,
        followup_text: str = "",
    ) -> Dict[str, Any]:
        found = find_persona(self.personas, name)
        if not found:
            return {"ok": False, "error": f"Persona '{name}' not found."}
        changed = found["id"] != self.active_persona.get("id")
        self.active_persona = found
        await self.send({
            "type": "persona_changed",
            "persona": found,
            "greeting": found.get("greeting", f"{found['name']} online."),
            "learned_count": len(load_learned(found["id"])),
        })
        if self.runtime_keys.get("gemini_key") and (changed or not (self.live and self.live.is_warm())):
            if from_live_tool:
                asyncio.create_task(self._reconnect_live(found, reconnect_greet, initial_text=followup_text))
            else:
                await self._reconnect_live(found, reconnect_greet, initial_text=followup_text)
        elif followup_text and self.live and self.live.is_warm():
            await self.live.send_text(followup_text)
        return {"ok": True, "active_persona": found["name"], "voice": found.get("voice")}

    async def handle_live_tool(self, _call_id: str, name: str, args: Dict[str, Any]) -> Dict[str, Any]:
        await self.send({"type": "status", "state": "working", "label": f"Running {name}…"})
        return await execute_tool(
            name=name,
            args=args,
            confirm_cb=self.request_confirmation,
            persona_switch_cb=lambda n: self.switch_persona(n, reconnect_greet=True, from_live_tool=True),
            confirm_tools=self.tool_registry["confirm_tools"],
            confirm_enabled=bool(self.settings.get("confirm_irreversible", True)),
            elevated_cb=self.run_elevated_action if self.elevated_pipe else None,
        )

    async def start_live(self) -> None:
        if not self.runtime_keys.get("gemini_key"):
            await self.send({"type": "error", "message": "Realtime voice needs a Gemini API key. Connect Gemini in Settings."})
            return
        try:
            await self._reconnect_live(self.active_persona, greet=False)
            await self.send({"type": "status", "state": "listening", "label": "Connecting voice…"})
        except Exception as exc:
            await self.send({"type": "offline", "message": f"Voice start failed: {exc}"})

    async def _emit_recent_action(self, action: str, status: str, detail: str) -> None:
        log_agent_action(action, status, detail)
        await self.send({
            "type": "recent_action",
            "entry": {
                "time": time.strftime("%H:%M:%S"),
                "persona": self.active_persona.get("name", "Vayu"),
                "action": action,
                "status": status,
                "detail": detail,
            },
        })

    async def handle_text_command(self, text: str, audio_b64: str = "") -> None:
        self._touch_activity()
        low = text.lower().strip()
        if "notepad kholo" in low or "open notepad" in low or "notepad open" in low:
            # Verify owner voice if profile is enrolled and audio was captured
            if (self.owner_embedding or self.owner_embedding_2) and audio_b64:
                ok, sim, err_reason = await asyncio.to_thread(self._is_voice_authorized, audio_b64)
                if not ok:
                    await self._handle_voice_rejection(sim, err_reason)
                    await self._emit_recent_action("open_notepad", "blocked", f"Voice check failed (sim={sim:.2f})")
                    return
            if not (self.elevated_pipe and self.elevated_token):
                honest_line = str(
                    self.active_persona.get(
                        "helper_off_line",
                        "Full-access helper abhi chal nahi raha hai. Settings se Grant karo pehle.",
                    )
                )
                await self._emit_recent_action("open_notepad", "blocked", "Full-access helper is not running")
                await self.send({"type": "subtitle", "role": "agent", "text": honest_line})
                if self.live and self.live.is_warm():
                    await self.live.speak_line(honest_line, rephrase=True)
                return
            res = await self.run_elevated_action("open_app", {"app": "notepad"})
            if res.get("ok"):
                confirm_line = str(self.active_persona.get("confirm_notepad", "Notepad khol diya hai."))
                await self._emit_recent_action("open_notepad", "done", f"Opened notepad.exe (pid={res.get('pid', '?')})")
                await self.send({"type": "subtitle", "role": "agent", "text": confirm_line})
                if self.live and self.live.is_warm():
                    await self.live.speak_line(confirm_line, rephrase=True)
            else:
                err_txt = f"Notepad open nahi ho paya: {res.get('error', 'unknown')}"
                await self._emit_recent_action("open_notepad", "failed", err_txt)
                await self.send({"type": "subtitle", "role": "agent", "text": err_txt})
            return

        risky_verbs = ("delete", "hata do", "mitao", "send email", "mail bhejo", "private file", "read private", "password")
        if any(v in low for v in risky_verbs):
            ask_line = f"Kholun? Haan ya na — '{text[:60]}'"
            await self.send({"type": "subtitle", "role": "agent", "text": ask_line})
            if self.live and self.live.is_warm():
                await self.live.speak_line("Ye thoda risky kaam hai. Kholun? Haan ya na?", rephrase=False)
            approved = await self.request_confirmation("risky_action", {"command": text}, ask_line)
            if not approved:
                await self._emit_recent_action("risky_action", "blocked", f"User declined: {text[:60]}")
                await self.send({"type": "subtitle", "role": "agent", "text": "Theek hai, ruk gayi. Kuch nahi kiya."})
                return

        if "brain claude karo" in low or "use claude" in low:
            self.settings["brain"] = "claude"
            save_settings(self.settings)
            await self.send({"type": "settings_updated", "settings": self.public_state(), "message": "Reasoning brain → Claude."})
            await self.send({"type": "subtitle", "role": "agent", "text": "Theek hai, ab reasoning ke liye Claude use karungi."})
            return
        if "brain gemini karo" in low or "use gemini" in low:
            self.settings["brain"] = "gemini"
            save_settings(self.settings)
            await self.send({"type": "settings_updated", "settings": self.public_state(), "message": "Reasoning brain → Gemini."})
            await self.send({"type": "subtitle", "role": "agent", "text": "Theek hai, ab reasoning ke liye Gemini use karungi."})
            return
        if "access band karo" in low or "revoke access" in low or "full access off" in low:
            await self.revoke_full_access()
            return
        if is_stop_followup_phrase(low):
            await self._mute_followups_today()
            return
        if "aaj kya kiya" in low or "today log" in low:
            summ = get_today_summary()
            await self.send({"type": "action_log", "data": summ})
            await self.send({"type": "subtitle", "role": "agent", "text": summ["summary_hinglish"]})
            return
        if any(q in low for q in ("kya chal raha hai", "kya kar rahe ho", "tum theek ho", "kya tum yeh kar sakte ho")):
            snap = self._self_snapshot()
            await self.send({"type": "subtitle", "role": "agent", "text": snap["summary_text"]})
            await self.send({"type": "self_snapshot", "snapshot": snap})
            return
        habit_cmd = extract_habit_voice_command(text)
        if habit_cmd:
            action, payload = habit_cmd
            if action == "show":
                await self.send({"type": "habits_list", "items": self.habit_store.list_habits()})
                return
            if action == "disable":
                self.settings["habit_learning_enabled"] = False
                self._last_focus_app = ""
                save_settings(self.settings)
                await self.send({"type": "notice", "message": "Habit learning band kar diya — ab kuch record nahi hoga."})
                await self.send({"type": "settings_updated", "settings": self.public_state(), "message": "Habit learning OFF."})
                return
            if action == "wipe":
                self.habit_store.wipe_all()
                await self.send({"type": "notice", "message": "Saare usage patterns aur habits clear kar diye."})
                await self.send({"type": "habits_list", "items": []})
                await self.send({"type": "settings_updated", "settings": self.public_state(), "message": "Habits cleared."})
                return
            if action == "forget":
                removed = self.habit_store.forget_matching(payload)
                await self.send({"type": "notice", "message": f"Bhool gaya ({removed} habits)." if removed else "Is naam ki koi aadat nahi mili."})
                await self.send({"type": "habits_list", "items": self.habit_store.list_habits()})
                return
        mem_cmd = extract_quick_memory_command(text)
        if mem_cmd:
            action, payload = mem_cmd
            if action == "show":
                await self.send({"type": "memory_graph", "items": self.mem_store.list_all(), "layer": load_persona_layer(self.active_persona["id"])})
                return
            if action == "reset_persona":
                layer = reset_persona_layer(self.active_persona["id"])
                await self.send({"type": "notice", "message": f"{self.active_persona['name']} personality sliders reset."})
                await self.send({"type": "memory_graph", "items": self.mem_store.list_all(), "layer": layer})
                return
            if action == "remember" and payload:
                ok, status_msg, _ = self.mem_store.remember(payload, category="facts", source="owner_voice")
                await self.send({"type": "notice", "message": "yaad kar liya" if ok else status_msg})
                await self.send({"type": "memory_graph", "items": self.mem_store.list_all(), "layer": load_persona_layer(self.active_persona["id"])})
                return
            if action == "forget" and payload:
                removed = self.mem_store.forget_matching(payload)
                await self.send({"type": "notice", "message": f"Bhool gaya ({removed} items)." if removed else "Iske jaisi koi memory nahi mili."})
                await self.send({"type": "memory_graph", "items": self.mem_store.list_all(), "layer": load_persona_layer(self.active_persona["id"])})
                return

        for p in self.personas:
            triggers = [a.lower() for a in p.get("aliases", [])] + [p["id"].lower(), p.get("name", "").lower()]
            explicit_hey = any(f"hey {t}" in low or f"hi {t}" in low for t in triggers if len(t) >= 3)
            explicit_switch = any(
                f"{t} mode" in low or f"{t} ko bulao" in low or f"{t} ban jao" in low or f"switch to {t}" in low
                for t in triggers
                if len(t) >= 3
            )
            if explicit_hey:
                # If caller included a question/task after "Hey <persona>", switch and answer immediately in character.
                cleaned = text.strip()
                has_payload = len(cleaned.split()) > 2
                await self.switch_persona(p["id"], reconnect_greet=not has_payload, followup_text=cleaned if has_payload else "")
                if has_payload and not (self.live and self.runtime_keys.get("gemini_key")):
                    # Fall through to text brain below using the newly switched persona.
                    break
                return
            if explicit_switch:
                await self.switch_persona(p["id"], reconnect_greet=True)
                return

        mode = self.settings.get("brain", "auto")
        if self.live and self.live.is_warm() and mode in ("gemini", "auto"):
            await self.live.send_text(text)
            return

        await self.send({"type": "status", "state": "working", "label": "Thinking…"})
        self.chat_history.append({"role": "user", "text": text})
        ctx = self._prompt_context()
        sys_prompt = build_system_prompt(
            self.active_persona,
            learned_notes=ctx["learned_notes"],
            owner_memory_ctx=ctx["owner_memory_ctx"],
        )
        try:
            reply, calls, provider_used, fallback_notice = await asyncio.to_thread(
                call_brain_with_fallback,
                mode,
                self.runtime_keys,
                self.claude_cli_found,
                sys_prompt,
                self.chat_history[-10:],
                self.tool_registry["active_tools"],
                None,
            )
            if fallback_notice:
                await self.send({"type": "notice", "message": fallback_notice})

            for c in calls:
                res = await execute_tool(
                    c["name"],
                    c["args"],
                    self.request_confirmation,
                    lambda n: self.switch_persona(n, reconnect_greet=True),
                    confirm_tools=self.tool_registry["confirm_tools"],
                    confirm_enabled=bool(self.settings.get("confirm_irreversible", True)),
                    elevated_cb=self.run_elevated_action if self.elevated_pipe else None,
                )
                if self.settings.get("habit_learning_enabled", False):
                    self.habit_store.record_event(
                        enabled=True,
                        event_type="task_intent",
                        app_name=str(c["args"].get("name") or c["args"].get("app") or ""),
                        target=str(c["name"]),
                        origin="owner_voice",
                        owner_verified=True,
                        custom_exclusions=list(self.settings.get("habit_exclusions") or []),
                    )
                self.chat_history.append({"role": "assistant", "tool_call": c})
                self.chat_history.append({"role": "user", "tool_result": {"id": c["id"], "name": c["name"], "result": res}})
                img_b64 = res.get("image_base64")
                follow_reply, _, follow_provider, follow_notice = await asyncio.to_thread(
                    call_brain_with_fallback,
                    mode,
                    self.runtime_keys,
                    self.claude_cli_found,
                    sys_prompt,
                    self.chat_history[-12:],
                    self.tool_registry["active_tools"],
                    img_b64,
                )
                if follow_notice:
                    await self.send({"type": "notice", "message": follow_notice})
                if follow_reply:
                    reply = follow_reply
                    provider_used = follow_provider

            final_text = reply or "Ho gaya."
            self.chat_history.append({"role": "assistant", "text": final_text})
            await self.send({
                "type": "subtitle",
                "role": "agent",
                "text": final_text,
                "provider": provider_used,
                "provider_label": PROVIDER_LABELS.get(provider_used, provider_used),
            })
            await self.send({"type": "status", "state": "idle", "label": "Idle"})
        except Exception as exc:
            err_msg = str(exc)
            if "getaddrinfo" in err_msg.lower() or "timed out" in err_msg.lower() or "network" in err_msg.lower():
                await self.send({"type": "offline", "message": "Internet offline lag raha hai — local PC tools abhi bhi available hain."})
            else:
                await self.send({"type": "error", "message": err_msg})

    async def run_calibration(self, test: str) -> None:
        if test == "haath":
            wins = await asyncio.to_thread(list_window_titles)
            summary = f"OK · {len(wins)} visible windows detected."
        elif test == "aankhen":
            with tempfile.NamedTemporaryFile(suffix=".tmp", delete=False) as f:
                tmp_path = Path(f.name)
                f.write(b"vayu-probe")
            ok_rw = tmp_path.read_bytes() == b"vayu-probe"
            tmp_path.unlink(missing_ok=True)
            shot = await asyncio.to_thread(capture_screenshot_b64, 640)
            summary = f"OK · File R/W={ok_rw}, vision frame {shot['width']}x{shot['height']} captured."
        elif test == "awaaz":
            res = await execute_tool("get_volume", {}, self.request_confirmation, lambda n: self.switch_persona(n))
            if res.get("ok"):
                summary = f"OK · Speaker chime played · volume {res['volume']}% (muted={res['muted']})."
            else:
                summary = f"WARN · Chime played; audio note: {res.get('error', 'unavailable')}"
        elif test == "roshni":
            w, h = pyautogui.size()
            cur = await asyncio.to_thread(get_display_brightness)
            if cur.get("ok"):
                orig = int(cur["brightness"])
                dim_lvl = max(15, orig - 30)
                await self.send({"type": "hud_bar", "kind": "brightness", "value": dim_lvl, "label": f"Dimming to {dim_lvl}%…"})
                await asyncio.to_thread(set_display_brightness, dim_lvl)
                await asyncio.sleep(1.1)
                await asyncio.to_thread(set_display_brightness, orig)
                await self.send({"type": "hud_bar", "kind": "brightness", "value": orig, "label": f"Restored to {orig}%"})
                summary = f"OK · Display {w}x{h} · brightness {orig}% → {dim_lvl}% → {orig}%."
            else:
                summary = f"OK · Display {w}x{h} detected ({cur.get('error', 'WMI unavailable')})."
        else:
            summary = f"Unknown test: {test}"
        await self.send({"type": "calib_result", "test": test, "summary": summary})

    def _run_scan_async(self) -> None:
        loop = self._loop

        def prog(pct: int, label: str) -> None:
            if loop:
                asyncio.run_coroutine_threadsafe(self.send({"type": "scan_progress", "percent": pct, "label": label}), loop)

        def worker() -> None:
            result = run_system_scan(progress_cb=prog)
            self.scan_cache = result
            self.claude_cli_found = bool(result.get("claude_cli_found"))
            if loop:
                asyncio.run_coroutine_threadsafe(self.send({"type": "scan_result", "scan": result, "settings": self.public_state()}), loop)

        threading.Thread(target=worker, daemon=True).start()

    def _start_model_downloads(self) -> None:
        loop = self._loop

        def emit(pct: int, msg: str, done: bool, err: str) -> None:
            if loop:
                asyncio.run_coroutine_threadsafe(
                    self.send({"type": "model_progress", "percent": pct, "message": msg, "done": done, "error": err}),
                    loop,
                )

        models = self.app_cfg.get("models", {})
        if not is_vad_ready():
            threading.Thread(
                target=download_vad_model,
                args=(models.get("vad_url", ""), emit),
                daemon=True,
            ).start()
        if not is_speaker_model_ready() and models.get("speaker_url"):
            threading.Thread(
                target=download_speaker_model,
                args=(models.get("speaker_url", ""), emit),
                daemon=True,
            ).start()

    def reload_runtime_configs(self) -> None:
        self.app_cfg = load_app_config()
        self.personas = load_personas()
        self.tool_registry = build_tool_registry()
        updated = find_persona(self.personas, self.active_persona["id"])
        if updated:
            self.active_persona = updated

    async def handle_connection(self, ws: Any) -> None:
        if AUTH_TOKEN:
            parsed = urllib.parse.urlparse(getattr(ws.request, "path", "/"))
            qs = urllib.parse.parse_qs(parsed.query)
            if qs.get("token", [""])[0] != AUTH_TOKEN:
                await ws.close(code=1008, reason="Unauthorized")
                return

        self.client_ws = ws
        self._loop = asyncio.get_running_loop()

        await self.send({
            "type": "hello",
            "personas": self.personas,
            "active_persona": self.active_persona,
            "settings": self.public_state(),
            "scan": self.scan_cache,
            "live_connected": self.live is not None,
            "notice": self.active_persona.get("greeting", "Ready when you are."),
        })

        if self.scan_cache is None:
            self._run_scan_async()
        self._start_model_downloads()
        if self._checkin_task:
            self._checkin_task.cancel()
        self._checkin_task = asyncio.create_task(self._checkin_scheduler_loop())
        if self._habit_task:
            self._habit_task.cancel()
        self._habit_task = asyncio.create_task(self._habit_tracker_loop())

        try:
            async for raw in ws:
                msg = json.loads(raw)
                mtype = msg.get("type")

                if mtype == "sync_secrets":
                    if "gemini_key" in msg:
                        self.runtime_keys["gemini_key"] = str(msg.get("gemini_key") or "")
                    if "claude_key" in msg:
                        self.runtime_keys["claude_key"] = str(msg.get("claude_key") or "")
                    if "voice_embedding" in msg:
                        raw_emb = str(msg.get("voice_embedding") or "")
                        self.owner_embedding = json.loads(raw_emb) if raw_emb else None
                    if "voice_embedding_2" in msg:
                        raw_emb2 = str(msg.get("voice_embedding_2") or "")
                        self.owner_embedding_2 = json.loads(raw_emb2) if raw_emb2 else None
                    if "pin_hash" in msg:
                        self.pin_hash = str(msg.get("pin_hash") or "")
                    if "habits_key" in msg and msg.get("habits_key"):
                        self.habit_store.set_master_key(str(msg.get("habits_key") or ""))
                    # Auto-test stored keys on app start / sync and emit real brain_status events.
                    if self.runtime_keys.get("gemini_key"):
                        asyncio.create_task(self._connect_and_broadcast("gemini", self.runtime_keys["gemini_key"]))
                    if self.runtime_keys.get("claude_key"):
                        asyncio.create_task(self._connect_and_broadcast("claude", self.runtime_keys["claude_key"]))
                    if self.claude_cli_found:
                        asyncio.create_task(self._connect_and_broadcast("claude_code", ""))
                    await self.send({"type": "settings_updated", "settings": self.public_state(), "message": "Encrypted state synced in memory."})
                elif mtype == "test_connection" or mtype == "connect_brain":
                    provider = str(msg.get("provider", "gemini"))
                    key_override = str(msg.get("api_key") or "").strip()
                    if key_override:
                        if provider == "gemini":
                            self.runtime_keys["gemini_key"] = key_override
                        elif provider == "claude":
                            self.runtime_keys["claude_key"] = key_override
                    else:
                        key_override = self.runtime_keys.get("claude_key" if provider == "claude" else "gemini_key", "")
                    await self._connect_and_broadcast(provider, key_override)
                elif mtype == "save_models":
                    updates = {}
                    for k in ("gemini_text", "gemini_live", "claude_text"):
                        if msg.get(k):
                            updates[k] = str(msg[k]).strip()
                    if updates:
                        self.app_cfg = save_model_config(updates)
                        await self.send({"type": "settings_updated", "settings": self.public_state(), "message": "Models updated."})
                elif mtype == "get_diagnostics":
                    await self.send({
                        "type": "diagnostics_data",
                        "logs": read_recent_logs(100),
                        "brain_states": self.brain_states,
                        "voice_backend": get_embedding_backend_name(),
                        "models": self.app_cfg.get("models", {}),
                    })
                elif mtype == "bind_full_access":
                    self.elevated_pipe = str(msg.get("pipeName") or "")
                    self.elevated_token = str(msg.get("pipeToken") or "")
                    await self._set_full_access_status("ON (idle)" if self.elevated_pipe else "OFF")
                    await self.send({"type": "settings_updated", "settings": self.public_state(), "message": "Full access: ON (idle)."})
                elif mtype == "revoke_full_access":
                    await self.revoke_full_access()
                elif mtype == "enroll_voice":
                    samples = msg.get("samples") or []
                    slot = int(msg.get("slot") or 1)
                    emb, used, reasons = await asyncio.to_thread(build_owner_embedding, samples)
                    if not emb:
                        err_txt = " | ".join(reasons[:3]) if reasons else "Not enough clear speech detected."
                        log_event("voice_auth", f"Enroll failed slot={slot}: {err_txt}", level="WARN")
                        await self.send({"type": "enroll_result", "ok": False, "slot": slot, "message": err_txt})
                    else:
                        if slot == 2:
                            self.owner_embedding_2 = emb
                        else:
                            self.owner_embedding = emb
                        log_event("voice_auth", f"Owner profile {slot} enrolled from {used} samples ({get_embedding_backend_name()})")
                        await self.send({"type": "enroll_result", "ok": True, "slot": slot, "used": used, "embedding_json": json.dumps(emb), "message": f"Owner profile {slot} enrolled from {used} samples."})
                elif mtype == "verify_voice":
                    ok, sim, err_reason = await asyncio.to_thread(self._is_voice_authorized, str(msg.get("audio") or ""))
                    if ok:
                        log_event("voice_auth", f"Owner voice verified (sim={sim})")
                        await self.send({"type": "voice_verified", "ok": True, "similarity": sim})
                    else:
                        await self._handle_voice_rejection(sim, err_reason)
                        await self.send({"type": "voice_verified", "ok": False, "similarity": sim, "error": err_reason})
                elif mtype == "test_voice":
                    ok, sim, err_reason = await asyncio.to_thread(self._is_voice_authorized, str(msg.get("audio") or ""))
                    if sim <= 0.0 or err_reason:
                        msg_txt = f"{err_reason or 'Voice model load nahi hua'} — PIN fallback recommended."
                    else:
                        msg_txt = f"Voice score: {sim:.2f} ({'MATCH ✓' if ok else 'BELOW THRESHOLD'})"
                    await self.send({"type": "voice_test_result", "ok": ok, "similarity": sim, "message": msg_txt, "error": err_reason})
                elif mtype == "set_pin":
                    pin = str(msg.get("pin") or "").strip()
                    if len(pin) < 4 or len(pin) > 8 or not pin.isdigit():
                        await self.send({"type": "pin_result", "ok": False, "message": "PIN must be 4 to 8 digits."})
                    else:
                        hashed = hash_pin(pin)
                        self.pin_hash = hashed
                        await self.send({"type": "pin_result", "ok": True, "pin_hash": hashed, "message": "Backup PIN encrypted & saved."})
                elif mtype == "unlock_pin":
                    pin = str(msg.get("pin") or "").strip()
                    if verify_pin(pin, self.pin_hash):
                        mins = float(self.app_cfg.get("voice_auth", {}).get("pin_unlock_minutes", 15))
                        self.pin_unlocked_until = time.time() + mins * 60.0
                        await self.send({"type": "pin_unlocked", "ok": True, "minutes": int(mins), "settings": self.public_state()})
                    else:
                        await self.send({"type": "pin_unlocked", "ok": False, "message": "Incorrect backup PIN."})
                elif mtype == "audio_in" and self.live:
                    self._touch_activity()
                    await self.live.send_audio(msg["data"])
                elif mtype == "voice_start":
                    self._touch_activity()
                    if not (self.live and self.live.is_warm()):
                        await self.start_live()
                elif mtype == "voice_stop":
                    # Keep the realtime brain session warm in the background; just stop streaming audio.
                    await self.send({"type": "status", "state": "idle", "label": f"{self.active_persona['name']} · Warm" if (self.live and self.live.is_warm()) else "Standby"})
                elif mtype == "stop":
                    if self.live:
                        await self.live.interrupt()
                    for fut in list(self.pending_confirms.values()):
                        if not fut.done():
                            fut.set_result(False)
                    await self.send({"type": "interrupted"})
                elif mtype == "text_command":
                    await self.handle_text_command(str(msg.get("text", "")).strip(), str(msg.get("audio") or ""))
                elif mtype == "set_persona_voice":
                    pid = str(msg.get("persona_id") or self.active_persona.get("id", "default")).strip().lower()
                    voice_name = str(msg.get("voice") or "").strip()
                    if voice_name in GEMINI_PREBUILT_VOICES:
                        pv = dict(self.settings.get("persona_voices") or {})
                        pv[pid] = voice_name
                        self.settings["persona_voices"] = pv
                        save_settings(self.settings)
                        await self.send({"type": "settings_updated", "settings": self.public_state(), "message": f"{pid} voice → {voice_name}"})
                        if self.active_persona.get("id") == pid and self.runtime_keys.get("gemini_key"):
                            asyncio.create_task(self._reconnect_live(self.active_persona, greet=False, voice_override=voice_name))
                elif mtype == "preview_voice":
                    pid = str(msg.get("persona_id") or self.active_persona.get("id", "default"))
                    persona = find_persona(self.personas, pid) or self.active_persona
                    voice_name = str(msg.get("voice") or self._voice_for_persona(persona))
                    sample = str(msg.get("text") or persona.get("sample_line") or persona.get("greeting") or "Namaste.")
                    if self.runtime_keys.get("gemini_key") and self.live and self.live.is_warm():
                        if voice_name != self.live.voice_override or persona.get("id") != self.live.persona.get("id"):
                            await self._reconnect_live(persona, greet=False, voice_override=voice_name, initial_text=f"(Speak this preview line naturally in Hinglish: {sample})")
                        else:
                            await self.live.speak_line(sample, rephrase=False)
                        await self.send({"type": "voice_preview_started", "persona_id": pid, "voice": voice_name, "text": sample, "via": "gemini_live"})
                    else:
                        await self.send({"type": "voice_preview_fallback", "persona_id": pid, "voice": voice_name, "text": sample, "reason": "Gemini Live not connected — using browser speech preview"})
                elif mtype == "speak_narration":
                    line = str(msg.get("text") or "").strip()
                    if line:
                        pid = str(msg.get("persona_id") or "default")
                        persona = find_persona(self.personas, pid) or self.active_persona
                        if self.live and self.live.is_warm():
                            await self.live.speak_line(line, rephrase=bool(msg.get("rephrase", True)))
                            await self.send({"type": "subtitle", "role": "agent", "text": line, "persona_id": persona.get("id"), "via": "gemini_live"})
                        else:
                            await self.send({"type": "subtitle", "role": "agent", "text": line, "persona_id": persona.get("id"), "via": "local_subtitle"})
                elif mtype == "switch_persona":
                    await self.switch_persona(str(msg.get("name", "")), reconnect_greet=bool(msg.get("greet", True)))
                elif mtype == "wake_persona":
                    self._touch_activity()
                    pname = str(msg.get("name", "")).strip()
                    phrase = str(msg.get("text", "")).strip()
                    if is_stop_followup_phrase(phrase):
                        await self._mute_followups_today()
                    else:
                        await self.switch_persona(pname or self.active_persona["id"], reconnect_greet=not phrase, followup_text=phrase)
                elif mtype == "memory_get":
                    await self.send({
                        "type": "memory_updated",
                        "memory": self.owner_memory,
                        "learned": load_learned(self.active_persona["id"]),
                        "persona_id": self.active_persona["id"],
                    })
                elif mtype == "memory_add":
                    bucket = str(msg.get("bucket", "pending_tasks"))
                    if bucket in VALID_BUCKETS:
                        self.owner_memory = add_memory_item(bucket, str(msg.get("text", "")))
                        await self.send({"type": "memory_updated", "memory": self.owner_memory, "learned": load_learned(self.active_persona["id"]), "persona_id": self.active_persona["id"]})
                elif mtype == "memory_remove":
                    bucket = str(msg.get("bucket", "pending_tasks"))
                    idx = int(msg.get("index", -1))
                    if bucket in VALID_BUCKETS:
                        self.owner_memory = remove_memory_item(bucket, idx)
                        await self.send({"type": "memory_updated", "memory": self.owner_memory, "learned": load_learned(self.active_persona["id"]), "persona_id": self.active_persona["id"]})
                elif mtype == "learned_add":
                    notes = append_learned(self.active_persona["id"], str(msg.get("note", "")))
                    await self.send({"type": "memory_updated", "memory": self.owner_memory, "learned": notes, "persona_id": self.active_persona["id"]})
                elif mtype == "learned_clear":
                    clear_learned(self.active_persona["id"])
                    await self.send({"type": "memory_updated", "memory": self.owner_memory, "learned": [], "persona_id": self.active_persona["id"]})
                elif mtype == "mute_followups_today":
                    await self._mute_followups_today()
                elif mtype == "mem_graph_get":
                    await self.send({"type": "memory_graph", "items": self.mem_store.list_all(), "layer": load_persona_layer(self.active_persona["id"])})
                elif mtype == "mem_graph_add":
                    ok, msg_txt, _ = self.mem_store.remember(str(msg.get("content", "")), str(msg.get("category", "facts")), source="owner_voice", pinned=bool(msg.get("pinned", False)))
                    await self.send({"type": "notice", "message": "yaad kar liya" if ok else msg_txt})
                    await self.send({"type": "memory_graph", "items": self.mem_store.list_all(), "layer": load_persona_layer(self.active_persona["id"])})
                elif mtype == "mem_graph_update":
                    self.mem_store.update_item(int(msg.get("id", 0)), content=msg.get("content"), category=msg.get("category"), pinned=msg.get("pinned"))
                    await self.send({"type": "memory_graph", "items": self.mem_store.list_all(), "layer": load_persona_layer(self.active_persona["id"])})
                elif mtype == "mem_graph_delete":
                    self.mem_store.delete_by_id(int(msg.get("id", 0)))
                    await self.send({"type": "memory_graph", "items": self.mem_store.list_all(), "layer": load_persona_layer(self.active_persona["id"])})
                elif mtype == "mem_graph_export":
                    await self.send({"type": "memory_export", "data": self.mem_store.export_all()})
                elif mtype == "mem_graph_wipe":
                    self.mem_store.wipe_all()
                    await self.send({"type": "memory_graph", "items": [], "layer": load_persona_layer(self.active_persona["id"])})
                elif mtype == "persona_reset_layer":
                    layer = reset_persona_layer(self.active_persona["id"])
                    await self.send({"type": "memory_graph", "items": self.mem_store.list_all(), "layer": layer})
                elif mtype == "habits_get":
                    await self.send({"type": "habits_list", "items": self.habit_store.list_habits()})
                elif mtype == "habits_update":
                    self.habit_store.update_habit(
                        int(msg.get("id", 0)),
                        label=msg.get("label"),
                        pinned=msg.get("pinned"),
                        muted=msg.get("muted"),
                    )
                    await self.send({"type": "habits_list", "items": self.habit_store.list_habits()})
                    await self.send({"type": "settings_updated", "settings": self.public_state(), "message": ""})
                elif mtype == "habits_delete":
                    self.habit_store.delete_habit(int(msg.get("id", 0)))
                    await self.send({"type": "habits_list", "items": self.habit_store.list_habits()})
                    await self.send({"type": "settings_updated", "settings": self.public_state(), "message": ""})
                elif mtype == "habits_export":
                    await self.send({"type": "habits_export_data", "data": self.habit_store.export_all()})
                elif mtype == "habits_wipe":
                    self.habit_store.wipe_all()
                    await self.send({"type": "habits_list", "items": []})
                    await self.send({"type": "settings_updated", "settings": self.public_state(), "message": "All habits wiped."})
                elif mtype == "habit_suggestion_response":
                    hid = int(msg.get("id", 0))
                    accepted = bool(msg.get("accepted"))
                    fb = self.habit_store.record_feedback(hid, accepted)
                    if accepted and msg.get("app_hint"):
                        await execute_tool(
                            "open_app",
                            {"name": str(msg.get("app_hint"))},
                            self.request_confirmation,
                            lambda n: self.switch_persona(n),
                            confirm_tools=self.tool_registry["confirm_tools"],
                            confirm_enabled=bool(self.settings.get("confirm_irreversible", True)),
                        )
                    elif fb.get("muted"):
                        await self.send({"type": "notice", "message": "Theek hai, ab yeh suggestion dobara nahi dunga."})
                    await self.send({"type": "habits_list", "items": self.habit_store.list_habits()})
                elif mtype == "habits_add_exclusion":
                    ex = str(msg.get("app") or "").strip().lower()[:40]
                    cur = list(self.settings.get("habit_exclusions") or [])
                    if ex and ex not in cur:
                        cur.append(ex)
                        self.settings["habit_exclusions"] = cur[:50]
                        save_settings(self.settings)
                    await self.send({"type": "settings_updated", "settings": self.public_state(), "message": "Exclusion updated."})
                elif mtype == "habits_remove_exclusion":
                    ex = str(msg.get("app") or "").strip().lower()
                    cur = [x for x in (self.settings.get("habit_exclusions") or []) if x != ex]
                    self.settings["habit_exclusions"] = cur
                    save_settings(self.settings)
                    await self.send({"type": "settings_updated", "settings": self.public_state(), "message": "Exclusion removed."})
                elif mtype == "get_today_log":
                    await self.send({"type": "action_log", "data": get_today_summary()})
                elif mtype == "get_self_snapshot":
                    await self.send({"type": "self_snapshot", "snapshot": self._self_snapshot()})
                elif mtype == "scan":
                    self._run_scan_async()
                elif mtype == "calibrate":
                    await self.run_calibration(str(msg.get("test", "")))
                elif mtype == "download_model":
                    self._start_model_downloads()
                elif mtype == "reload_config":
                    self.reload_runtime_configs()
                    await self.send({
                        "type": "config_reloaded",
                        "personas": self.personas,
                        "active_persona": self.active_persona,
                        "settings": self.public_state(),
                    })
                elif mtype == "confirm_response":
                    fut = self.pending_confirms.get(msg.get("id"))
                    if fut and not fut.done():
                        fut.set_result(bool(msg.get("approved")))
                elif mtype == "save_settings":
                    if msg.get("brain") in ("auto", "gemini", "claude", "claude_code"):
                        self.settings["brain"] = msg["brain"]
                    if msg.get("default_persona"):
                        self.settings["default_persona"] = msg["default_persona"]
                    if "onboarding_done" in msg:
                        self.settings["onboarding_done"] = bool(msg["onboarding_done"])
                    if "onboarding_step" in msg:
                        self.settings["onboarding_step"] = max(1, min(14, int(msg["onboarding_step"])))
                    if msg.get("language") in ("hinglish", "en"):
                        self.settings["language"] = msg["language"]
                    if "confirm_irreversible" in msg:
                        self.settings["confirm_irreversible"] = bool(msg["confirm_irreversible"])
                    if "remember_full_access" in msg:
                        self.settings["remember_full_access"] = bool(msg["remember_full_access"])
                    if "second_factor_required" in msg:
                        self.settings["second_factor_required"] = bool(msg["second_factor_required"])
                    if "agent_max_steps" in msg:
                        self.settings["agent_max_steps"] = max(1, min(25, int(msg["agent_max_steps"])))
                    if "agent_max_seconds" in msg:
                        self.settings["agent_max_seconds"] = max(15, min(600, int(msg["agent_max_seconds"])))
                    if "ask_first_private" in msg:
                        self.settings["ask_first_private"] = bool(msg["ask_first_private"])
                    if "ask_first_send" in msg:
                        self.settings["ask_first_send"] = bool(msg["ask_first_send"])
                    if "voice_strictness" in msg:
                        self.settings["voice_strictness"] = max(0.5, min(0.95, float(msg["voice_strictness"])))
                    if "owner_name" in msg:
                        self.settings["owner_name"] = str(msg["owner_name"] or "").strip()[:60]
                    if "followups_enabled" in msg:
                        self.settings["followups_enabled"] = bool(msg["followups_enabled"])
                    if "max_checkins_per_day" in msg:
                        self.settings["max_checkins_per_day"] = max(0, min(10, int(msg["max_checkins_per_day"])))
                    if "quiet_start" in msg:
                        self.settings["quiet_start"] = str(msg["quiet_start"] or "22:00")[:5]
                    if "quiet_end" in msg:
                        self.settings["quiet_end"] = str(msg["quiet_end"] or "08:00")[:5]
                    if "dnd_enabled" in msg:
                        self.settings["dnd_enabled"] = bool(msg["dnd_enabled"])
                    if "habit_learning_enabled" in msg:
                        self.settings["habit_learning_enabled"] = bool(msg["habit_learning_enabled"])
                        if not self.settings["habit_learning_enabled"]:
                            self._last_focus_app = ""
                    if "habit_auto_open" in msg:
                        self.settings["habit_auto_open"] = bool(msg["habit_auto_open"])
                    if "habit_max_suggestions_per_day" in msg:
                        self.settings["habit_max_suggestions_per_day"] = max(0, min(10, int(msg["habit_max_suggestions_per_day"])))
                    if "habit_min_repeats" in msg:
                        self.settings["habit_min_repeats"] = max(2, min(15, int(msg["habit_min_repeats"])))
                    save_settings(self.settings)
                    await self.send({"type": "settings_updated", "settings": self.public_state(), "message": "Settings saved."})
        except Exception as exc:
            log_crash("ws_handler", traceback.format_exc())
            await self.send({"type": "error", "message": f"Backend error: {exc}"})
        finally:
            if self._checkin_task:
                self._checkin_task.cancel()
                self._checkin_task = None
            if self._habit_task:
                self._habit_task.cancel()
                self._habit_task = None
            if self.live:
                await self.live.close()
                self.live = None
            if self.client_ws is ws:
                self.client_ws = None


async def main() -> None:
    supported, msg = check_windows_supported()
    if not supported:
        print(msg, file=sys.stderr)
        sys.exit(2)

    server = VayuServer()
    async with websockets.serve(server.handle_connection, "127.0.0.1", PORT, max_size=8 * 1024 * 1024):
        print(f"Vayu backend listening on ws://127.0.0.1:{PORT}")
        await asyncio.Future()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception:
        log_crash("fatal", traceback.format_exc())
        sys.exit(1)
