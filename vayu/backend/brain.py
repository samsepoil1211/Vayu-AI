import json
import subprocess
import time
from typing import Any, Dict, List, Optional, Tuple
import urllib.error
import urllib.request

from security import load_app_config
from system_scan import detect_claude_cli

PROVIDER_LABELS = {
    "gemini": "Gemini API",
    "claude": "Claude API",
    "claude_code": "Claude Code CLI",
}


def _post_json(url: str, body: Dict[str, Any], headers: Dict[str, str], timeout: int = 40) -> Dict[str, Any]:
    data = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json", **headers},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", errors="replace")[:320]
        raise RuntimeError(f"HTTP {err.code}: {detail}") from err


def test_provider_connection(provider: str, api_key: str = "") -> Dict[str, Any]:
    """Perform a real tiny call against the selected provider. Never logs api_key."""
    models = load_app_config().get("models", {})
    t0 = time.monotonic()
    try:
        if provider == "gemini":
            if not api_key:
                return {"ok": False, "provider": provider, "reason": "Gemini API key is empty.", "latency_ms": 0}
            model = models.get("gemini_text", "gemini-helium")
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            _post_json(url, {"contents": [{"role": "user", "parts": [{"text": "Reply with ok"}]}]}, {"x-goog-api-key": api_key}, timeout=15)
            return {"ok": True, "provider": provider, "reason": f"Connected to {model}", "latency_ms": int((time.monotonic() - t0) * 1000)}

        if provider == "claude":
            if not api_key:
                return {"ok": False, "provider": provider, "reason": "Claude API key is empty.", "latency_ms": 0}
            model = models.get("claude_text", "claude-sonnet-4-20250514")
            _post_json(
                "https://api.anthropic.com/v1/messages",
                {"model": model, "max_tokens": 16, "messages": [{"role": "user", "content": "Reply with ok"}]},
                {"x-api-key": api_key, "anthropic-version": "2023-06-01"},
                timeout=15,
            )
            return {"ok": True, "provider": provider, "reason": f"Connected to {model}", "latency_ms": int((time.monotonic() - t0) * 1000)}

        if provider == "claude_code":
            cli = detect_claude_cli()
            if not cli:
                return {"ok": False, "provider": provider, "reason": "claude CLI not found on PATH.", "latency_ms": 0}
            proc = subprocess.run(
                [cli, "-p", "Reply with ok", "--output-format", "text"],
                capture_output=True,
                text=True,
                timeout=25,
                check=False,
            )
            if proc.returncode != 0:
                msg = (proc.stderr or proc.stdout or f"Exit {proc.returncode}").strip()[:240]
                return {"ok": False, "provider": provider, "reason": msg, "latency_ms": int((time.monotonic() - t0) * 1000)}
            return {"ok": True, "provider": provider, "reason": "Claude Code CLI authenticated", "latency_ms": int((time.monotonic() - t0) * 1000)}

        return {"ok": False, "provider": provider, "reason": f"Unknown provider: {provider}", "latency_ms": 0}
    except Exception as exc:
        return {"ok": False, "provider": provider, "reason": str(exc)[:280], "latency_ms": int((time.monotonic() - t0) * 1000)}


def _gemini_tools(active_tools: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return [{"functionDeclarations": active_tools}] if active_tools else []


def _claude_tools(active_tools: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return [{"name": t["name"], "description": t["description"], "input_schema": t["parameters"]} for t in active_tools]


def resolve_provider_order(mode: str, keys: Dict[str, str], has_claude_cli: bool) -> List[str]:
    available: List[str] = []
    if keys.get("gemini_key"):
        available.append("gemini")
    if keys.get("claude_key"):
        available.append("claude")
    if has_claude_cli:
        available.append("claude_code")
    if not available:
        return []

    if mode == "auto":
        # When both Gemini & Claude exist, prefer Claude for reasoning/tools while Gemini Live runs voice.
        pref = ["claude", "claude_code", "gemini"]
    elif mode == "claude":
        pref = ["claude", "claude_code", "gemini"]
    elif mode == "claude_code":
        pref = ["claude_code", "claude", "gemini"]
    else:
        pref = ["gemini", "claude", "claude_code"]

    return [p for p in pref if p in available]


def call_brain_with_fallback(
    mode: str,
    keys: Dict[str, str],
    has_claude_cli: bool,
    system_prompt: str,
    messages: List[Dict[str, Any]],
    active_tools: List[Dict[str, Any]],
    image_b64: Optional[str] = None,
) -> Tuple[str, List[Dict[str, Any]], str, str]:
    """Returns (text, tool_calls, provider_used, hinglish_fallback_notice)."""
    order = resolve_provider_order(mode, keys, has_claude_cli)
    if not order:
        raise RuntimeError("No brain connected. Open Settings to connect Gemini, Claude, or Claude Code.")

    models = load_app_config().get("models", {})
    errors: List[str] = []

    for idx, provider in enumerate(order):
        try:
            if provider == "gemini":
                text, calls = _call_gemini(keys["gemini_key"], models.get("gemini_text", "gemini-helium"), system_prompt, messages, active_tools, image_b64)
            elif provider == "claude":
                text, calls = _call_claude(keys["claude_key"], models.get("claude_text", "claude-sonnet-4-20250514"), system_prompt, messages, active_tools, image_b64)
            else:
                text, calls = _call_claude_code(system_prompt, messages)

            notice = ""
            if idx > 0:
                failed = PROVIDER_LABELS.get(order[0], order[0])
                active = PROVIDER_LABELS.get(provider, provider)
                notice = f"{failed} abhi respond nahi kar raha ({errors[0][:80]}) — {active} pe shift ho gaya hoon."
            return text, calls, provider, notice
        except Exception as exc:
            errors.append(str(exc))

    raise RuntimeError(f"All connected brains failed: {' | '.join(errors)[:360]}")


def _call_gemini(
    api_key: str,
    model: str,
    system_prompt: str,
    messages: List[Dict[str, Any]],
    active_tools: List[Dict[str, Any]],
    image_b64: Optional[str],
) -> Tuple[str, List[Dict[str, Any]]]:
    contents = []
    for m in messages:
        role = "user" if m["role"] == "user" else "model"
        parts: List[Dict[str, Any]] = []
        if m.get("text"):
            parts.append({"text": m["text"]})
        if m.get("tool_call"):
            tc = m["tool_call"]
            parts.append({"functionCall": {"name": tc["name"], "args": tc.get("args", {})}})
        if m.get("tool_result"):
            tr = m["tool_result"]
            parts.append({"functionResponse": {"name": tr["name"], "response": tr["result"]}})
        if parts:
            contents.append({"role": role, "parts": parts})

    if image_b64 and contents and contents[-1]["role"] == "user":
        contents[-1]["parts"].append({"inlineData": {"mimeType": "image/png", "data": image_b64}})

    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    payload: Dict[str, Any] = {
        "systemInstruction": {"parts": [{"text": system_prompt}]},
        "contents": contents,
    }
    tools_payload = _gemini_tools(active_tools)
    if tools_payload:
        payload["tools"] = tools_payload

    res = _post_json(url, payload, {"x-goog-api-key": api_key})
    text_parts: List[str] = []
    calls: List[Dict[str, Any]] = []
    for cand in res.get("candidates", []):
        for part in cand.get("content", {}).get("parts", []):
            if "text" in part:
                text_parts.append(part["text"])
            if "functionCall" in part:
                fc = part["functionCall"]
                calls.append({"id": fc.get("id", fc["name"]), "name": fc["name"], "args": fc.get("args", {})})
    return " ".join(text_parts).strip(), calls


def _call_claude(
    api_key: str,
    model: str,
    system_prompt: str,
    messages: List[Dict[str, Any]],
    active_tools: List[Dict[str, Any]],
    image_b64: Optional[str],
) -> Tuple[str, List[Dict[str, Any]]]:
    c_msgs = []
    for m in messages:
        if m.get("tool_call"):
            tc = m["tool_call"]
            c_msgs.append(
                {
                    "role": "assistant",
                    "content": [{"type": "tool_use", "id": tc.get("id", tc["name"]), "name": tc["name"], "input": tc.get("args", {})}],
                }
            )
            continue
        if m.get("tool_result"):
            tr = m["tool_result"]
            c_msgs.append(
                {
                    "role": "user",
                    "content": [{"type": "tool_result", "tool_use_id": tr.get("id", tr["name"]), "content": json.dumps(tr["result"])[:6000]}],
                }
            )
            continue
        content: List[Dict[str, Any]] = []
        if m.get("text"):
            content.append({"type": "text", "text": m["text"]})
        if image_b64 and m is messages[-1] and m["role"] == "user":
            content.append({"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": image_b64}})
        c_msgs.append({"role": "user" if m["role"] == "user" else "assistant", "content": content})

    payload: Dict[str, Any] = {
        "model": model,
        "max_tokens": 1024,
        "system": system_prompt,
        "messages": c_msgs,
    }
    tools_payload = _claude_tools(active_tools)
    if tools_payload:
        payload["tools"] = tools_payload

    res = _post_json(
        "https://api.anthropic.com/v1/messages",
        payload,
        {"x-api-key": api_key, "anthropic-version": "2023-06-01"},
    )
    text_parts: List[str] = []
    calls: List[Dict[str, Any]] = []
    for block in res.get("content", []):
        if block.get("type") == "text":
            text_parts.append(block.get("text", ""))
        elif block.get("type") == "tool_use":
            calls.append({"id": block["id"], "name": block["name"], "args": block.get("input", {})})
    return " ".join(text_parts).strip(), calls


def _call_claude_code(system_prompt: str, messages: List[Dict[str, Any]]) -> Tuple[str, List[Dict[str, Any]]]:
    cli = detect_claude_cli()
    if not cli:
        raise RuntimeError("claude CLI not found on PATH.")
    last_user = next((m.get("text", "") for m in reversed(messages) if m.get("role") == "user" and m.get("text")), "")
    prompt = f"{system_prompt}\n\nUser: {last_user}".strip()
    proc = subprocess.run(
        [cli, "-p", prompt, "--output-format", "text"],
        capture_output=True,
        text=True,
        timeout=45,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError((proc.stderr or proc.stdout or f"Claude Code exit {proc.returncode}").strip()[:240])
    return proc.stdout.strip(), []
