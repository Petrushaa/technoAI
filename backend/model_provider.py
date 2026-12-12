"""Bounded model transport and provider-specific tool calling."""
from collections import deque
from dataclasses import dataclass
import json
import os
import re
import ssl
from threading import Lock
from time import monotonic, time
from typing import Protocol
from uuid import uuid4

import httpx


class ModelError(Exception):
    """Stable failure code, safe to show without transmitting provider errors."""


class RequestLimit:
    def __init__(self, maximum, window):
        self.maximum, self.window = maximum, window
        self.requests = deque()
        self.lock = Lock()

    def take(self):
        with self.lock:
            now = monotonic()
            while self.requests and self.requests[0] <= now - self.window:
                self.requests.popleft()
            if len(self.requests) >= self.maximum:
                raise ModelError("rate_limit")
            self.requests.append(now)


REQUESTS = RequestLimit(24, 60)
OAUTH_URL = "https://ngw.devices.sberbank.ru:9443/api/v2/oauth"
GIGA_URL = "https://api.giga.chat/v1/chat/completions"
MAX_BYTES = 192_000


@dataclass
class Reply:
    message: dict
    calls: list[dict]


class ModelProvider(Protocol):
    name: str
    model: str
    scope: str

    def complete(self, messages: list[dict], tools: list[dict], deadline: float) -> Reply: ...
    def tool_result(self, name: str, content: str) -> dict: ...


def post_json(url, deadline, *, ca_file=None, **request):
    if (remaining := deadline - monotonic()) <= 0:
        raise ModelError("timeout")
    REQUESTS.take()
    try:
        verify = ssl.create_default_context(cafile=ca_file) if ca_file else True
        with httpx.Client(trust_env=False, follow_redirects=False, verify=verify,
                          timeout=min(remaining, 15.0)) as client:
            with client.stream("POST", url, **request) as response:
                response.raise_for_status()
                body = bytearray()
                for chunk in response.iter_bytes():
                    if monotonic() >= deadline:
                        raise ModelError("timeout")
                    body.extend(chunk)
                    if len(body) > MAX_BYTES:
                        raise ModelError("response_too_large")
        payload = json.loads(body)
        if not isinstance(payload, dict):
            raise ModelError("invalid_response")
        return payload
    except httpx.TimeoutException:
        raise ModelError("timeout") from None
    except httpx.HTTPStatusError as exc:
        code = {401: "authorization_failed", 403: "authorization_failed", 429: "rate_limit"}
        raise ModelError(code.get(exc.response.status_code, "provider_unavailable")) from None
    except (httpx.RequestError, OSError):
        raise ModelError("provider_unavailable") from None
    except (ValueError, RecursionError):
        raise ModelError("invalid_response") from None


def message_content(message):
    content = message.get("content") or ""
    if not isinstance(content, str) or len(content) > 24_000:
        raise ModelError("invalid_response")
    return content


class Ollama:
    name = "ollama"
    scope = "local"

    def __init__(self, model, port):
        self.model = model
        self.url = f"http://127.0.0.1:{port}/api/chat"

    def complete(self, messages, tools, deadline):
        reply = post_json(self.url, deadline, json={
            "model": self.model, "messages": messages, "stream": False,
            "tools": [{"type": "function", "function": tool} for tool in tools],
            "options": {"temperature": 0, "num_predict": 1000},
        })
        try:
            msg = reply["message"]
            if reply.get("remote_host") or msg.get("remote_host"):
                raise ModelError("remote_model")
            calls = [c["function"] for c in msg.get("tool_calls", [])]
            message = {"role": "assistant", "content": message_content(msg)}
            if calls:
                message["tool_calls"] = [{"function": c} for c in calls]
            # Some models need their thinking field in the history to resume after a tool call.
            if isinstance(msg.get("thinking"), str) and len(msg["thinking"]) <= 12_000:
                message["thinking"] = msg["thinking"]
            return Reply(message, calls)
        except (KeyError, TypeError, AttributeError):
            raise ModelError("invalid_response") from None

    def tool_result(self, name, content):
        return {"role": "tool", "tool_name": name, "content": content}


class GigaChat:
    name = "gigachat"
    scope = "synthetic"

    def __init__(self, model, key, scope, ca_file=None):
        self.model = model
        self.key = key
        self.oauth_scope = scope
        self.ca_file = ca_file
        self.access_token = ""
        self.expires = 0

    def token(self, deadline):
        if time() + 30 >= self.expires:
            token = post_json(OAUTH_URL, deadline, ca_file=self.ca_file,
                              headers={"Authorization": "Basic " + self.key, "RqUID": str(uuid4()),
                                       "Accept": "application/json"},
                              data={"scope": self.oauth_scope})
            access, expires = token.get("access_token"), token.get("expires_at")
            if not isinstance(access, str) or not access or type(expires) not in (int, float):
                raise ModelError("authorization_failed")
            self.access_token = access
            self.expires = expires / 1000 if expires > 10**11 else expires
        return self.access_token

    def complete(self, messages, tools, deadline):
        token = self.token(deadline)
        reply = post_json(GIGA_URL, deadline, ca_file=self.ca_file,
                          headers={"Authorization": "Bearer " + token},
                          json={"model": self.model, "messages": messages, "stream": False,
                                "functions": tools, "function_call": "auto",
                                "temperature": 0, "max_tokens": 1000})
        try:
            msg = reply["choices"][0]["message"]
            message = {"role": "assistant", "content": message_content(msg)}
            call = msg.get("function_call")
            if call is not None:
                message["function_call"] = call
                if isinstance(msg.get("functions_state_id"), str):
                    message["functions_state_id"] = msg["functions_state_id"]
            return Reply(message, [call] if call is not None else [])
        except (IndexError, KeyError, TypeError, AttributeError):
            raise ModelError("invalid_response") from None

    def tool_result(self, name, content):
        return {"role": "function", "name": name, "content": content}


def provider_for(data_scope):
    provider = os.getenv("TECHNOAI_GENAI_PROVIDER", "off").lower()
    if provider == "off":
        raise ModelError("disabled")
    if provider == "gigachat" and data_scope != "synthetic":
        raise ModelError("external_project_blocked")
    model = os.getenv("TECHNOAI_GENAI_MODEL", "").strip()
    if provider == "ollama":
        if os.getenv("TECHNOAI_OLLAMA_OFFLINE") != "1":
            raise ModelError("local_offline_required")
        port = os.getenv("TECHNOAI_OLLAMA_PORT", "11434")
        if (not re.fullmatch(r"[a-zA-Z0-9._:/-]{1,120}", model) or "cloud" in model.lower()
                or not re.fullmatch(r"[0-9]{1,5}", port) or not 1 <= int(port) <= 65535):
            raise ModelError("invalid_settings")
        return Ollama(model, int(port))
    if provider == "gigachat":
        key = os.getenv("TECHNOAI_GIGACHAT_KEY", "").strip()
        if not key:
            raise ModelError("missing_api_key")
        scope = os.getenv("TECHNOAI_GIGACHAT_SCOPE", "GIGACHAT_API_PERS")
        if (not re.fullmatch(r"[a-zA-Z0-9+/=]+", key) or not model
                or scope not in {"GIGACHAT_API_PERS", "GIGACHAT_API_B2B", "GIGACHAT_API_CORP"}):
            raise ModelError("invalid_settings")
        return GigaChat(model, key, scope, os.getenv("TECHNOAI_GIGACHAT_CA_FILE") or None)
    raise ModelError("invalid_settings")
