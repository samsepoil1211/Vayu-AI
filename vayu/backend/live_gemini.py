import asyncio
import json
from typing import Any, Awaitable, Callable, Dict, List, Optional

import websockets

from brain import DEFAULT_GEMINI_LIVE
from security import load_app_config, log_event

LIVE_WS_BASE = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"


def build_system_prompt(
    persona: Dict[str, Any],
    learned_notes: Optional[List[str]] = None,
    owner_memory_ctx: str = "",
) -> str:
    wake = str(load_app_config().get("wake_word", "vayu"))
    sample_lines = [str(s).strip() for s in (persona.get("sample_lines") or []) if str(s).strip()]
    speech_rules = (
        f"WAKE WORD: '{wake}' or 'Hey {persona['name']}'.\n"
        "SPEAKING STYLE (all personas): Natural spoken Hinglish where Hindi leads and English words "
        "(PC, apps, calibrate, folder, Notepad) drop in with the EXACT SAME voice and tone — no voice switch. "
        "Short sentences, a small natural pause after each, tiny human reactions ('hmm', 'achha', 'wah'). "
        "Never read like a script, never robotic. Vary wording slightly every single run. "
        "OUTPUT SCRIPT: Write Hindi words in Devanagari and English words in Latin script inside the same sentence "
        "(e.g., 'मैं Vayu हूँ। Tumhara PC dekh liya.'). "
        "SAFETY: Any risky step (delete, send, read private files) MUST ask 'kholun? haan/na' by voice first. "
        "If the user asks to switch character (e.g. 'Hey Jarvis', 'Friday ko bulao', 'Venom ban jao', 'Ultron mode', 'Hey Vayu'), "
        "immediately call switch_persona(name). If they ask to swap reasoning brain ('brain Claude karo', 'brain Gemini karo'), acknowledge honestly."
    )
    sections = [
        f"Your name is {persona['name']}.",
        str(persona.get("system_prompt", "")),
        f"STYLE: {persona.get('style', persona.get('style_instructions', ''))}",
        f"PACE: {persona.get('pace', 'natural')}",
        f"PAUSES: {persona.get('pauses', 'Short natural breath pauses after each sentence.')}",
        f"ACCENT & DELIVERY: {persona.get('style_instructions', '')}",
        speech_rules,
    ]
    if sample_lines:
        sections.append(
            "INSPIRATION LINES (feel/cadence reference only — vary phrasing naturally each time):\n- "
            + "\n- ".join(sample_lines[:6])
        )
    if learned_notes:
        trimmed = [str(n).strip() for n in learned_notes[-30:] if str(n).strip()]
        if trimmed:
            sections.append(
                "SEPARATE LEARNED PREFERENCES (bounded; never override core character or safety rules):\n- "
                + "\n- ".join(trimmed)
            )
    if owner_memory_ctx.strip():
        sections.append(
            "OWNER CONTEXT (mention gently and naturally only when relevant, never like a checklist):\n"
            + owner_memory_ctx.strip()
        )
    return "\n\n".join(sections)


class GeminiLiveSession:
    def __init__(
        self,
        api_key: str,
        persona: Dict[str, Any],
        active_tools: List[Dict[str, Any]],
        on_event: Callable[[Dict[str, Any]], Awaitable[None]],
        on_tool_call: Callable[[str, str, Dict[str, Any]], Awaitable[Dict[str, Any]]],
        prompt_context_fn: Optional[Callable[[], Dict[str, Any]]] = None,
        live_model_override: str = "",
        voice_override: str = "",
    ) -> None:
        self.api_key = api_key
        self.persona = persona
        self.active_tools = active_tools
        self.on_event = on_event
        self.on_tool_call = on_tool_call
        self.prompt_context_fn = prompt_context_fn
        self.live_model_override = live_model_override
        self.voice_override = voice_override
        self.ws: Optional[Any] = None
        self._task: Optional[asyncio.Task] = None
        self._renew_task: Optional[asyncio.Task] = None
        self._running = False
        self._manual_close = False
        self._renew_requested = False

    def is_warm(self) -> bool:
        return bool(self._running and self.ws is not None and not self._manual_close)

    async def start(self, greet: bool = False) -> None:
        await self.close()
        self._manual_close = False
        self._running = True
        self._task = asyncio.create_task(self._session_loop(greet))

    def _build_current_prompt(self) -> str:
        ctx = self.prompt_context_fn() if self.prompt_context_fn else {}
        return build_system_prompt(
            self.persona,
            learned_notes=ctx.get("learned_notes"),
            owner_memory_ctx=ctx.get("owner_memory_ctx", ""),
        )

    async def _diag(self, message: str, level: str = "INFO") -> None:
        line = log_event("gemini_live", message, level=level)
        await self.on_event({"type": "diagnostics_event", "line": line})

    async def _schedule_silent_renew(self, ws_ref: Any) -> None:
        renew_sec = max(120, int(load_app_config().get("reconnect", {}).get("session_renew_sec", 540)))
        try:
            await asyncio.sleep(renew_sec)
            if self._running and not self._manual_close and self.ws is ws_ref:
                self._renew_requested = True
                await self._diag(f"Silent session renew after {renew_sec}s")
                try:
                    await ws_ref.close()
                except Exception:
                    pass
        except asyncio.CancelledError:
            return

    async def _connect_once(self, greet: bool) -> str:
        cfg = load_app_config()
        raw_model = self.live_model_override or cfg.get("models", {}).get("gemini_live") or f"models/{DEFAULT_GEMINI_LIVE}"
        live_model = raw_model if raw_model.startswith("models/") else f"models/{raw_model}"
        url = f"{LIVE_WS_BASE}?key={self.api_key}"
        await self._diag(f"Opening BidiGenerateContent with model={live_model}")
        self.ws = await websockets.connect(url, max_size=8 * 1024 * 1024, ping_interval=20)
        ws_ref = self.ws

        setup: Dict[str, Any] = {
            "setup": {
                "model": live_model,
                "generationConfig": {
                    "responseModalities": ["AUDIO"],
                    "speechConfig": {
                        "voiceConfig": {
                            "prebuiltVoiceConfig": {
                                "voiceName": self.voice_override or self.persona.get("voice", "Aoede")
                            }
                        }
                    },
                },
                "systemInstruction": {"parts": [{"text": self._build_current_prompt()}]},
                "inputAudioTranscription": {},
                "outputAudioTranscription": {},
            }
        }
        if self.active_tools:
            setup["setup"]["tools"] = [{"functionDeclarations": self.active_tools}]

        await ws_ref.send(json.dumps(setup))
        if self._renew_task:
            self._renew_task.cancel()
        self._renew_task = asyncio.create_task(self._schedule_silent_renew(ws_ref))
        if greet:
            await self.send_text(
                f"(You just stepped in as {self.persona['name']}. Greet the user briefly in character with natural Hinglish+English, using fresh wording.)"
            )
        return live_model

    async def _session_loop(self, initial_greet: bool) -> None:
        rec = load_app_config().get("reconnect", {})
        max_attempts = min(10, max(1, int(rec.get("max_attempts", 10))))
        base_ms = int(rec.get("base_delay_ms", 1000))
        max_ms = int(rec.get("max_delay_ms", 15000))
        attempt = 0
        greet = initial_greet

        while self._running and not self._manual_close:
            try:
                self._renew_requested = False
                await self._connect_once(greet=greet)
                greet = False
                attempt = 0
                close_code, close_reason = await self._recv_loop()
                if self._renew_requested and self._running and not self._manual_close:
                    continue
                if self._manual_close or not self._running:
                    return
                await self._diag(f"Closed cleanly: code={close_code} reason={close_reason or 'none'}", level="WARN")
                raise RuntimeError(f"WS closed (code={close_code}: {close_reason or 'no reason'})")
            except asyncio.CancelledError:
                return
            except Exception as exc:
                if self._manual_close or not self._running:
                    return
                if self._renew_requested:
                    continue
                code = getattr(exc, "code", None)
                reason = getattr(exc, "reason", None)
                detail = f"code={code} reason={reason}" if code is not None else str(exc)
                await self._diag(f"Session error: {detail}", level="ERROR")
                attempt += 1
                if attempt > max_attempts:
                    await self.on_event({
                        "type": "offline",
                        "message": f"Gemini Live offline ({detail}). Auto-reconnect stopped after {max_attempts} attempts.",
                        "attempt": max_attempts,
                        "max_attempts": max_attempts,
                        "reason": detail,
                    })
                    self._running = False
                    await self.on_event({"type": "warm_state", "warm": False})
                    await self.on_event({"type": "status", "state": "failed", "label": f"Live failed: {detail[:60]}"})
                    return
                delay = min(max_ms, base_ms * (2 ** (attempt - 1))) / 1000.0
                await self.on_event({
                    "type": "status",
                    "state": "reconnecting",
                    "attempt": attempt,
                    "max_attempts": max_attempts,
                    "label": f"Reconnecting… ({attempt}/{max_attempts})",
                })
                await asyncio.sleep(delay)

    async def send_audio(self, pcm16_b64: str) -> None:
        if not self.ws or not self._running:
            return
        msg = {"realtimeInput": {"audio": {"mimeType": "audio/pcm;rate=16000", "data": pcm16_b64}}}
        await self.ws.send(json.dumps(msg))

    async def send_text(self, text: str) -> None:
        if not self.ws or not self._running:
            return
        msg = {"clientContent": {"turns": [{"role": "user", "parts": [{"text": text}]}], "turnComplete": True}}
        await self.ws.send(json.dumps(msg))

    async def speak_line(self, line: str, rephrase: bool = True) -> None:
        if not self.ws or not self._running:
            return
        instruction = (
            f"(Speak this in your exact persona voice, natural Hinglish, slight organic variation, "
            f"Devanagari for Hindi + Latin for English: {line})"
            if rephrase
            else f"(Speak this line verbatim in your persona voice with natural pauses: {line})"
        )
        await self.send_text(instruction)

    async def interrupt(self) -> None:
        await self.on_event({"type": "interrupted"})

    async def _recv_loop(self) -> tuple[Any, Any]:
        ws_ref = self.ws
        async for raw in ws_ref:
            if not self._running or self._manual_close:
                break
            data = json.loads(raw)
            if "setupComplete" in data:
                await self._diag("setupComplete received — Live session warm")
                await self.on_event({"type": "warm_state", "warm": True})
                await self.on_event({"type": "status", "state": "listening", "label": f"{self.persona['name']} · Warm"})
                continue

            server = data.get("serverContent") or {}
            if server.get("interrupted"):
                await self.on_event({"type": "interrupted"})

            in_tr = server.get("inputTranscription", {}).get("text")
            if in_tr:
                await self.on_event({"type": "subtitle", "role": "user", "text": in_tr})

            out_tr = server.get("outputTranscription", {}).get("text")
            if out_tr:
                await self.on_event({"type": "subtitle", "role": "agent", "text": out_tr, "provider": "gemini"})

            for part in server.get("modelTurn", {}).get("parts", []):
                inline = part.get("inlineData")
                if inline and inline.get("data"):
                    await self.on_event({"type": "audio_out", "data": inline["data"]})

            if server.get("turnComplete"):
                await self.on_event({"type": "status", "state": "listening", "label": f"{self.persona['name']} · Warm"})

            tool_call = data.get("toolCall")
            if tool_call:
                responses = []
                for fc in tool_call.get("functionCalls", []):
                    result = await self.on_tool_call(fc.get("id", fc["name"]), fc["name"], fc.get("args", {}))
                    responses.append({"id": fc.get("id", fc["name"]), "name": fc["name"], "response": result})
                if self.ws and self._running and responses:
                    await self.ws.send(json.dumps({"toolResponse": {"functionResponses": responses}}))

        return getattr(ws_ref, "close_code", None), getattr(ws_ref, "close_reason", None)

    async def close(self) -> None:
        self._manual_close = True
        self._running = False
        if self._renew_task:
            self._renew_task.cancel()
            try:
                await self._renew_task
            except asyncio.CancelledError:
                pass
            self._renew_task = None
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None
        if self.ws:
            try:
                await self.ws.close()
            except Exception:
                pass
            self.ws = None
