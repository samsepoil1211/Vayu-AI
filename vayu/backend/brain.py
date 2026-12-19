import json
import subprocess
import time
from typing import Any, Dict, List, Optional, Tuple
import urllib.error
import urllib.request

from security import load_app_config, log_event, save_model_config, scrub_secrets
from system_scan import detect_claude_cli

PROVIDER_LABELS = {
    "gemini": "Gemini API",
    "claude": "Claude API",
    "claude_code": "Claude Code CLI",
}

DEFAULT_GEMINI_TEXT = "gemini-2.5-flash"
DEFAULT_GEMINI_LIVE = "gemini-2.5-flash-native-audio-preview-12-2025"
DEFAULT_CLAUDE_TEXT = "claude-sonnet-5-5"


def map_http_error(code: int, detail: str = "") -> str:
    if code == 400:
        return "Key galat hai (400)"
    if code in (401, 403):
        return f"Key reject hui ({code})"
    if code == 404:
        return "Model nahi mila (404)"
    if code == 429:
        return "Quota khatam (429)"
    if code >= 500:
        return f"Provider server error ({code})"
    snippet = scrub_secrets(detail).strip()[:120]
    return f"HTTP {code}: {snippet}" if snippet else f"HTTP {code}"


def _classify_exception(exc: Exception) -> str:
    if isinstance(exc, urllib.error.HTTPError):
        return map_http_error(exc.code)
    if isinstance(exc, (urllib.error.URLError, TimeoutError, OSError)):
        return "Internet nahi hai"
    msg = scrub_secrets(str(exc)).strip()
    low = msg.lower()
    if "400" in low:
        return "Key galat hai (400)"
    if "401" in low or "403" in low:
        return "Key reject hui"
    if "404" in low:
        return "Model nahi mila (404)"
    if "429" in low or "quota" in low:
        return "Quota khatam (429)"
    if "getaddrinfo" in low or "timed out" in low or "network" in low or "connection" in low:
        return "Internet nahi hai"
    return msg[:220] or "Connection failed"


def _http_json(
    url: str,
    headers: Dict[str, str],
    body: Optional[Dict[str, Any]] = None,
    timeout: int = 20,
) -> Dict[str, Any]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    method = "POST" if body is not None else "GET"
    req_headers = dict(headers)
    if data is not None:
        req_headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", errors="replace")[:320]
        mapped = map_http_error(err.code, detail)
        log_event("brain_http", f"{method} {url.split('?')[0]} -> {err.code} {mapped}", level="WARN")
        raise RuntimeError(mapped) from err
    except (urllib.error.URLError, TimeoutError, OSError) as err:
        log_event("brain_http", f"{method} {url.split('?')[0]} -> network error: {err}", level="WARN")
        raise RuntimeError("Internet nahi hai") from err


def list_gemini_models(api_key: str) -> List[Dict[str, Any]]:
    res = _http_json(
        "https://generativelanguage.googleapis.com/v1beta/models",
        {"x-goog-api-key": api_key},
        body=None,
        timeout=15,
    )
    return list(res.get("models") or [])


def pick_gemini_models(
    models_raw: List[Dict[str, Any]],
    preferred_text: str = DEFAULT_GEMINI_TEXT,
    preferred_live: str = DEFAULT_GEMINI_LIVE,
) -> Tuple[str, str, List[str], List[str]]:
    """Returns (chosen_text_id, chosen_live_full_name, text_model_ids, live_model_names)."""
    text_ids: List[str] = []
    live_names: List[str] = []
    for item in models_raw:
        full_name = str(item.get("name") or "")
        short_id = full_name.removeprefix("models/")
        methods = item.get("supportedGenerationMethods") or []
        if "generateContent" in methods and short_id:
            text_ids.append(short_id)
        if "bidiGenerateContent" in methods and full_name:
            live_names.append(full_name)

    pref_text_short = preferred_text.removeprefix("models/")
    if pref_text_short in text_ids:
        chosen_text = pref_text_short
    elif DEFAULT_GEMINI_TEXT in text_ids:
        chosen_text = DEFAULT_GEMINI_TEXT
    else:
        flash = [m for m in text_ids if "flash" in m.lower()]
        chosen_text = sorted(flash, reverse=True)[0] if flash else (text_ids[0] if text_ids else pref_text_short)

    pref_live_full = preferred_live if preferred_live.startswith("models/") else f"models/{preferred_live}"
    default_live_full = f"models/{DEFAULT_GEMINI_LIVE}"
    if pref_live_full in live_names:
        chosen_live = pref_live_full
    elif default_live_full in live_names:
        chosen_live = default_live_full
    elif live_names:
        chosen_live = sorted(live_names, reverse=True)[0]
    else:
        chosen_live = ""

    return chosen_text, chosen_live, sorted(text_ids), sorted(live_names)


def list_claude_models(api_key: str) -> List[Dict[str, Any]]:
    res = _http_json(
        "https://api.anthropic.com/v1/models",
        {"x-api-key": api_key, "anthropic-version": "2023-06-01"},
        body=None,
        timeout=15,
    )
    return list(res.get("data") or [])


def pick_claude_model(
    models_raw: List[Dict[str, Any]],
    preferred_model: str = DEFAULT_CLAUDE_TEXT,
) -> Tuple[str, List[str]]:
    ids = [str(item.get("id") or "") for item in models_raw if item.get("id")]
    if preferred_model in ids:
        chosen = preferred_model
    elif DEFAULT_CLAUDE_TEXT in ids:
        chosen = DEFAULT_CLAUDE_TEXT
    else:
        sonnets = [m for m in ids if "sonnet" in m.lower()]
        chosen = sorted(sonnets, reverse=True)[0] if sonnets else (sorted(ids, reverse=True)[0] if ids else preferred_model)
    return chosen, sorted(ids)


def is_subscription_oauth_token(key: str) -> bool:
    low = key.strip().lower()
    return low.startswith("sk-ant-oat") or low.startswith("ya29.") or low.startswith("bearer ")


def connect_provider(
    provider: str,
    api_key: str = "",
    preferred_text: str = "",
    preferred_live: str = "",
) -> Dict[str, Any]:
    """Real connect flow: (a) list-models, (b) pick real model, (c) tiny generate call. Never logs api_key."""
    cfg_models = load_app_config().get("models", {})
    checked_at = time.strftime("%H:%M:%S")
    t0 = time.monotonic()

    try:
        if provider == "gemini":
            clean_key = api_key.strip()
            if not clean_key:
                return {"ok": False, "provider": provider, "model": "", "reason": "Key khali hai", "latency_ms": 0, "checked_at": checked_at}
            if is_subscription_oauth_token(clean_key):
                return {"ok": False, "provider": provider, "model": "", "reason": "OAuth token allowed nahi hai — API key daalo", "latency_ms": 0, "checked_at": checked_at}

            raw_models = list_gemini_models(clean_key)
            chosen_text, chosen_live, text_list, live_list = pick_gemini_models(
                raw_models,
                preferred_text=preferred_text or cfg_models.get("gemini_text", DEFAULT_GEMINI_TEXT),
                preferred_live=preferred_live or cfg_models.get("gemini_live", f"models/{DEFAULT_GEMINI_LIVE}"),
            )
            if not text_list:
                return {"ok": False, "provider": provider, "model": "", "reason": "Model nahi mila", "latency_ms": int((time.monotonic() - t0) * 1000), "checked_at": checked_at}

            # Tiny real generate call to confirm quota & billing work.
            _http_json(
                f"https://generativelanguage.googleapis.com/v1beta/models/{chosen_text}:generateContent",
                {"x-goog-api-key": clean_key},
                body={"contents": [{"role": "user", "parts": [{"text": "ok"}]}]},
                timeout=15,
            )
            updates = {"gemini_text": chosen_text}
            if chosen_live:
                updates["gemini_live"] = chosen_live
            save_model_config(updates)
            latency = int((time.monotonic() - t0) * 1000)
            log_event("brain", f"Gemini connected: text={chosen_text} live={chosen_live or 'none'} ({latency} ms)")
            return {
                "ok": True,
                "provider": provider,
                "model": chosen_text,
                "live_model": chosen_live,
                "models": text_list,
                "live_models": live_list,
                "latency_ms": latency,
                "reason": "",
                "checked_at": checked_at,
            }

        if provider == "claude":
            clean_key = api_key.strip()
            if not clean_key:
                return {"ok": False, "provider": provider, "model": "", "reason": "Key khali hai", "latency_ms": 0, "checked_at": checked_at}
            if is_subscription_oauth_token(clean_key):
                return {"ok": False, "provider": provider, "model": "", "reason": "Subscription OAuth token allowed nahi hai — Anthropic API key daalo", "latency_ms": 0, "checked_at": checked_at}

            raw_models = list_claude_models(clean_key)
            chosen_model, model_list = pick_claude_model(
                raw_models,
                preferred_model=preferred_text or cfg_models.get("claude_text", DEFAULT_CLAUDE_TEXT),
            )
            _http_json(
                "https://api.anthropic.com/v1/messages",
                {"x-api-key": clean_key, "anthropic-version": "2023-06-01"},
                body={"model": chosen_model, "max_tokens": 12, "messages": [{"role": "user", "content": "ok"}]},
                timeout=15,
            )
            save_model_config({"claude_text": chosen_model})
            latency = int((time.monotonic() - t0) * 1000)
            log_event("brain", f"Claude connected: model={chosen_model} ({latency} ms)")
            return {
                "ok": True,
                "provider": provider,
                "model": chosen_model,
                "models": model_list,
                "latency_ms": latency,
                "reason": "",
                "checked_at": checked_at,
            }

        if provider == "claude_code":
            cli = detect_claude_cli()
            if not cli:
                return {"ok": False, "provider": provider, "model": "", "reason": "claude CLI PATH par nahi mila", "latency_ms": 0, "checked_at": checked_at}
            proc = subprocess.run(
                [cli, "-p", "ok", "--output-format", "text"],
                capture_output=True,
                text=True,
                timeout=25,
                check=False,
            )
            latency = int((time.monotonic() - t0) * 1000)
            if proc.returncode != 0:
                msg = scrub_secrets(proc.stderr or proc.stdout or f"Exit {proc.returncode}").strip()[:200]
                log_event("brain", f"Claude Code check failed: {msg}", level="WARN")
                return {"ok": False, "provider": provider, "model": "", "reason": msg, "latency_ms": latency, "checked_at": checked_at}
            log_event("brain", f"Claude Code CLI connected ({latency} ms)")
            return {"ok": True, "provider": provider, "model": "claude-cli", "models": ["claude-cli"], "latency_ms": latency, "reason": "", "checked_at": checked_at}

        return {"ok": False, "provider": provider, "model": "", "reason": f"Unknown provider: {provider}", "latency_ms": 0, "checked_at": checked_at}
    except Exception as exc:
        reason = _classify_exception(exc)
        latency = int((time.monotonic() - t0) * 1000)
        log_event("brain", f"{provider} connect failed: {reason} ({latency} ms)", level="WARN")
        return {"ok": False, "provider": provider, "model": "", "reason": reason, "latency_ms": latency, "checked_at": checked_at}


def test_provider_connection(provider: str, api_key: str = "") -> Dict[str, Any]:
    return connect_provider(provider, api_key=api_key)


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

    if mode in ("auto", "claude"):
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
                text, calls = _call_gemini(
                    keys["gemini_key"],
                    models.get("gemini_text", DEFAULT_GEMINI_TEXT),
                    system_prompt,
                    messages,
                    active_tools,
                    image_b64,
                )
            elif provider == "claude":
                text, calls = _call_claude(
                    keys["claude_key"],
                    models.get("claude_text", DEFAULT_CLAUDE_TEXT),
                    system_prompt,
                    messages,
                    active_tools,
                    image_b64,
                )
            else:
                text, calls = _call_claude_code(system_prompt, messages)

            notice = ""
            if idx > 0:
                failed = PROVIDER_LABELS.get(order[0], order[0])
                active = PROVIDER_LABELS.get(provider, provider)
                notice = f"{failed} abhi respond nahi kar raha ({errors[0][:80]}) — {active} pe shift ho gayi hoon."
            return text, calls, provider, notice
        except Exception as exc:
            err_msg = _classify_exception(exc)
            errors.append(err_msg)
            log_event("brain", f"{provider} call failed: {err_msg}", level="WARN")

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

    res = _http_json(url, {"x-goog-api-key": api_key}, body=payload, timeout=40)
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

    res = _http_json(
        "https://api.anthropic.com/v1/messages",
        {"x-api-key": api_key, "anthropic-version": "2023-06-01"},
        body=payload,
        timeout=40,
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
        raise RuntimeError("claude CLI PATH par nahi mila")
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
        raise RuntimeError(scrub_secrets(proc.stderr or proc.stdout or f"Claude Code exit {proc.returncode}").strip()[:240])
    return proc.stdout.strip(), []
