"""Gemini 통합 클라이언트 — Gemini 호출은 모두 여기를 거친다.

    generate_json     글 판단 (컷 판단·장면 점수·수정 요청)   SDK generate_content + 응답 스키마
    analyze_video     영상 장면 이해 (장면 분석)              SDK files 업로드 + interactions
    transcribe_audio  받아쓰기 (단어 시각)                    REST generateContent (SDK가 audioTranscription을 버림)

재시도·대체 모델·오류 분류(한도 초과 / 일시 오류 / 치명 오류)·사용량 집계를 세 호출이 함께 쓴다.

예전 문제와 대응
    - 30초 타임아웃이 실제로는 안 걸렸다 → SDK의 HTTP 타임아웃(http_options.timeout)을 쓴다
    - 들여쓴 JSON을 '복구 로직'이 망가뜨려 AI 판단이 버려졌다 → 응답 스키마 강제, 파싱은 원문 그대로 먼저
    - 키·모델 이름·재시도가 파일마다 달랐다 → settings 한 곳 + 여기 한 곳
    - 같은 입력이면 같은 응답을 저장해 다시 쓴다 → 한도 절약, 오프라인 시연 때 그대로 재생
"""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import random
import re
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, TypeVar

from pydantic import BaseModel

from ..errors import AIError, AIUnavailable, Canceled
from ..settings import Settings
from ..storage.cache import JsonCache

log = logging.getLogger("vibecut.ai")

T = TypeVar("T")
REST_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
_SETTINGS_TIMEOUT = -1.0
VIDEO_POLL_SEC = 3.0          # 올린 영상의 처리 상태를 묻는 간격
VIDEO_WAIT_SEC = 600.0        # 처리(PROCESSING)가 이보다 오래 걸리면 포기 → 화면 변화 감지로 대신
VIDEO_CALL_TIMEOUT = 600.0    # 장면 분석 호출 한 번의 HTTP 제한
_HTTP_5XX = re.compile(r"\b(500|502|503|504)\b")
QUOTA_RETRIES = 3             # 429(한도 초과)를 받으면 기다렸다 다시 보내는 최대 횟수 (받아쓰기)
QUOTA_WAIT_SEC = 60.0         # 오류에 retryDelay가 없을 때 기다리는 시간
QUOTA_WAIT_MAX = 300.0        # retryDelay가 이보다 길거나 하루 한도(PerDay)면 기다려도 소용없어 바로 실패
_RETRY_IN = re.compile(r"retry in ([\d.]+)\s*s", re.IGNORECASE)


@dataclass
class Usage:
    """요청 수·토큰. 작업(job) 기록과 평가 지표에 남긴다."""
    requests: int = 0
    cache_hits: int = 0
    prompt_tokens: int = 0
    output_tokens: int = 0
    by_model: dict[str, int] = field(default_factory=dict)
    tokens_by_model: dict[str, list[int]] = field(default_factory=dict)   # 모델 → [입력, 출력] (모델별 비용 계산용)
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    def add(self, model: str, prompt_tokens: int, output_tokens: int) -> None:
        with self._lock:
            self.requests += 1
            self.prompt_tokens += prompt_tokens
            self.output_tokens += output_tokens
            self.by_model[model] = self.by_model.get(model, 0) + 1
            tokens = self.tokens_by_model.setdefault(model, [0, 0])
            tokens[0] += prompt_tokens
            tokens[1] += output_tokens

    def hit(self) -> None:
        with self._lock:
            self.cache_hits += 1

    def to_dict(self) -> dict:
        return {"requests": self.requests, "cache_hits": self.cache_hits, "prompt_tokens": self.prompt_tokens,
                "output_tokens": self.output_tokens, "by_model": dict(self.by_model),
                "tokens_by_model": {m: list(t) for m, t in self.tokens_by_model.items()}}


def classify_error(error: BaseException) -> str:
    """quota(한도 초과: 다른 모델로) | transient(잠시 후 재시도) | fatal(재시도해도 소용없음)."""
    code = getattr(error, "code", None) or getattr(error, "status_code", None)
    if code == 429:
        return "quota"
    if code in (500, 502, 503, 504):
        return "transient"
    text = f"{type(error).__name__} {error}"
    if re.search(r"\b429\b", text) or "RESOURCE_EXHAUSTED" in text or "quota" in text.lower():
        return "quota"
    transient = ("UNAVAILABLE", "INTERNAL", "DEADLINE", "Timeout", "timed out",
                 "ConnectError", "RemoteProtocolError", "ReadError", "Connection", "JSONDecodeError", "empty")
    if isinstance(error, (TimeoutError, json.JSONDecodeError, ConnectionError)) or _HTTP_5XX.search(text) \
            or any(t in text for t in transient):
        return "transient"
    return "fatal"


def quota_info(details: list | None, message: str = "") -> dict:
    """429 오류 본문의 error.details → {"violations": [{metric, id, value, dimensions}], "retry_delay": 초|None}.
    QuotaFailure(어느 한도인지)·RetryInfo(얼마 뒤 다시)를 읽는다. RetryInfo가 없으면 메시지의 'retry in Ns'."""
    info: dict = {"violations": [], "retry_delay": None}
    for d in details or []:
        kind = str(d.get("@type", "")) if isinstance(d, dict) else ""
        if kind.endswith("QuotaFailure"):
            for v in d.get("violations") or []:
                info["violations"].append({"metric": v.get("quotaMetric", ""), "id": v.get("quotaId", ""),
                                           "value": v.get("quotaValue", ""),
                                           "dimensions": v.get("quotaDimensions") or {}})
        elif kind.endswith("RetryInfo"):
            try:
                info["retry_delay"] = float(str(d.get("retryDelay", "")).rstrip("s"))
            except ValueError:
                pass
    if info["retry_delay"] is None and (m := _RETRY_IN.search(message or "")):
        info["retry_delay"] = float(m.group(1))
    return info


def quota_summary(info: dict | None) -> str:
    """경고·로그용 한 줄: '한도 <quotaId>(<metric>) = <value>, retryDelay 37s'"""
    if not info:
        return ""
    parts = [f"{v['id'] or '?'}({v['metric'] or '?'}) = {v['value'] or '?'}" for v in info["violations"]]
    if info.get("retry_delay") is not None:
        parts.append(f"retryDelay {info['retry_delay']:.0f}s")
    return "한도 " + ", ".join(parts) if parts else ""


def quota_wait_sec(error: BaseException) -> float | None:
    """한도 초과 뒤 기다릴 시간. retryDelay가 있으면 그만큼, 없으면 60초.
    하루 한도·너무 긴 대기는 None(기다리지 않음)."""
    info = getattr(error, "quota", None) or {}
    if any("perday" in str(v.get("id", "")).lower() for v in info.get("violations", [])):
        return None
    delay = info.get("retry_delay")
    if delay is None:
        return QUOTA_WAIT_SEC
    return None if delay > QUOTA_WAIT_MAX else max(1.0, delay)


def strip_fence(text: str) -> str:
    text = (text or "").strip()
    if text.startswith("```"):
        text = text.split("\n", 1)[1] if "\n" in text else ""
        if text.rstrip().endswith("```"):
            text = text.rstrip()[:-3]
    return text.strip()


def parse_json(text: str) -> Any:
    """응답 문자열 → JSON. 원문 그대로 먼저, 안 되면 바깥 {…}/[…]만, 배열이 잘렸으면 완성된 객체까지만."""
    text = strip_fence(text)
    if not text:
        raise json.JSONDecodeError("빈 응답", "", 0)
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    starts = [i for i in (text.find("{"), text.find("[")) if i >= 0]
    if not starts:
        raise json.JSONDecodeError("JSON이 아닙니다", text, 0)
    start = min(starts)
    closer = "}" if text[start] == "{" else "]"
    end = text.rfind(closer)
    if end > start:
        try:
            return json.loads(text[start:end + 1])
        except json.JSONDecodeError:
            pass
    if text[start] == "[":                       # 잘린 배열: 마지막으로 닫힌 객체까지
        last = text.rfind("}")
        if last > start:
            return json.loads(text[start:last + 1] + "]")
    raise json.JSONDecodeError("JSON을 해석하지 못했습니다", text, 0)


def clean_schema(node: Any) -> Any:
    """Gemini JSON Schema가 지원하지 않는 키(default 등)를 뺀다."""
    if isinstance(node, dict):
        return {k: clean_schema(v) for k, v in node.items() if k not in ("default", "examples")}
    if isinstance(node, list):
        return [clean_schema(v) for v in node]
    return node


def schema_payload(schema: type[BaseModel] | dict | None) -> Any:
    """응답 스키마 → Gemini에 보낼 JSON Schema. (AI 캐시 키에도 들어가므로 모델 클래스 이름을 바꾸지 않는다)"""
    if schema is None:
        return None
    if isinstance(schema, dict):
        return clean_schema(schema)
    return clean_schema(schema.model_json_schema())


def _token_count(usage: Any, *names: str) -> int:
    """SDK·REST 응답마다 다른 이름의 토큰 수를 찾는다."""
    for name in names:
        value = usage.get(name) if isinstance(usage, dict) else getattr(usage, name, None)
        if value:
            return int(value)
    return 0


class GeminiClient:
    def __init__(self, settings: Settings, cache_dir: Path | None = None, usage: Usage | None = None,
                 sleep=time.sleep):
        self.settings = settings
        self.cache = JsonCache(cache_dir)
        self.usage = usage or Usage()
        self._sleep = sleep
        # 한도 대기를 대신 맡는 콜백 (seconds, purpose, n, total) — 작업이 진행 메시지를 띄우고 취소를 확인한다.
        # 없으면 그냥 sleep. 작업마다 with_usage 사본에 따로 단다.
        self.on_quota_wait: Callable[[float, str, int, int], None] | None = None
        self._clients: dict[float | None, Any] = {}
        self._client_lock = threading.Lock()

    @property
    def available(self) -> bool:
        return self.settings.ai_live

    def with_usage(self, usage: Usage) -> GeminiClient:
        """SDK 연결·캐시는 같이 쓰고 사용량만 따로 모으는 사본 (작업마다 사용량을 기록할 때)."""
        clone = GeminiClient.__new__(GeminiClient)
        clone.__dict__.update(self.__dict__)
        clone.usage = usage
        return clone

    def _require(self) -> None:
        if not self.available:
            raise AIUnavailable("오프라인 모드이거나 Gemini 키가 없습니다.")

    # ------------------------------------------------------------ 공통: 재시도

    def _attempts(self, call: Callable[[], T], purpose: str, model: str, quota_retries: int = 0) -> T:
        """일시 오류는 잠시 쉬고 다시, 치명 오류는 바로 실패 (마지막 오류를 그대로 올린다).
        한도 초과(429)는 quota_retries번까지 retryDelay(없으면 60초)만큼 기다렸다 다시 보내고, 그 밖에는 바로 실패
        (글 판단은 0 → 대체 모델로 넘어간다)."""
        retries = self.settings.gemini_retries
        attempt = waited = 0
        while True:
            try:
                return call()
            except Exception as error:  # SDK 예외 종류가 버전마다 달라 문자열로 분류한다
                kind = classify_error(error)
                log.warning("Gemini %s 실패 (%s, %s, %d회차): %s", purpose or "호출", model, kind,
                            attempt + waited + 1, str(error)[:200])
                if kind == "quota":
                    wait = quota_wait_sec(error) if waited < quota_retries else None
                    if wait is None:
                        error.quota_retries_used = waited          # 경고 문구용: 몇 번 기다렸다 실패했는지
                        raise
                    waited += 1
                    log.warning("Gemini %s 한도 대기 %.0f초 후 다시 시도 (%d/%d)", purpose or "호출", wait,
                                waited, quota_retries)
                    if self.on_quota_wait is not None:
                        self.on_quota_wait(wait, purpose, waited, quota_retries)
                    else:
                        self._sleep(wait)
                    continue
                if (kind == "fatal" and not isinstance(error, ValueError)) or attempt >= retries:
                    raise
                self._sleep(min(20.0, 1.5 * (2 ** attempt)) + random.uniform(0, 0.5))
                attempt += 1

    @staticmethod
    def _failure(error: BaseException | None) -> AIError:
        message = str(error)[:300] if error else "알 수 없는 오류"
        if error is not None and classify_error(error) == "quota":
            message = "Gemini 사용 한도 초과 (429). " + message
        failure = AIError(message)
        for name in ("status_code", "quota", "quota_retries_used"):   # 한도 정보는 경고 문구까지 들고 간다
            if hasattr(error, name):
                setattr(failure, name, getattr(error, name))
        return failure

    # ------------------------------------------------------------ SDK 연결

    def _sdk(self, timeout: float | None = _SETTINGS_TIMEOUT):
        """SDK 클라이언트. timeout None은 제한 없음 (영상 업로드·분석은 오래 걸린다)."""
        timeout = self.settings.gemini_timeout if timeout == _SETTINGS_TIMEOUT else timeout
        with self._client_lock:
            if timeout not in self._clients:
                from google import genai
                from google.genai import types
                options = types.HttpOptions(timeout=int(timeout * 1000)) if timeout else None
                self._clients[timeout] = genai.Client(api_key=self.settings.api_key, http_options=options)
            return self._clients[timeout]

    # ------------------------------------------------------------ 글 판단 (JSON)

    def cache_key(self, model: str, prompt: str, schema: Any, temperature: float) -> str:
        raw = json.dumps([model, prompt, schema, temperature], ensure_ascii=False, sort_keys=True)
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()

    def _call(self, model: str, prompt: str, schema: Any, temperature: float, max_output_tokens: int,
              timeout: float | None = None) -> str:
        from google.genai import types
        config = types.GenerateContentConfig(temperature=temperature, max_output_tokens=max_output_tokens,
                                             response_mime_type="application/json")
        if schema is not None:
            config.response_json_schema = schema
        sdk = self._sdk() if timeout is None else self._sdk(timeout=timeout)   # None = 설정값(기본 90초)
        response = sdk.models.generate_content(model=model, contents=prompt, config=config)
        meta = getattr(response, "usage_metadata", None)
        self.usage.add(model, _token_count(meta, "prompt_token_count"), _token_count(meta, "candidates_token_count"))
        text = getattr(response, "text", None) or ""
        if not text.strip():
            raise AIError("Gemini가 빈 응답을 돌려줬습니다 (empty).")
        return text

    def generate_json(self, prompt: str, schema: type[BaseModel] | dict | None = None, *, model: str | None = None,
                      temperature: float = 0.2, max_output_tokens: int = 8192, purpose: str = "",
                      timeout: float | None = None) -> Any:
        """JSON 응답을 받아 파싱해 돌려준다. schema가 Pydantic 모델이면 그 모델로 검증한 dict.
        한도 초과면 대체 모델로 넘어간다.
        timeout: 이 호출 한 번의 제한 시간(초). None이면 설정값(VIBECUT_GEMINI_TIMEOUT, 기본 90초)"""
        schema_json = schema_payload(schema)
        primary = model or self.settings.models.text
        key = self.cache_key(primary, prompt, schema_json, temperature)
        cached = self.cache.get(f"{key}.json")
        if isinstance(cached, dict) and "data" in cached:
            self.usage.hit()
            log.info("AI 응답 캐시 사용 (%s)", purpose or primary)
            return cached["data"]
        self._require()
        models = [primary]
        fallback = self.settings.models.text_fallback
        if fallback and fallback != primary:
            models.append(fallback)
        last: BaseException | None = None
        for model_name in models:
            def call(model_name: str = model_name) -> Any:
                extra = {"timeout": timeout} if timeout is not None else {}   # 안 줄 때는 예전 호출 모양 그대로
                data = parse_json(self._call(model_name, prompt, schema_json, temperature, max_output_tokens, **extra))
                if isinstance(schema, type) and issubclass(schema, BaseModel):
                    data = schema.model_validate(data).model_dump()
                return data
            try:
                data = self._attempts(call, purpose, model_name)
            except Exception as error:
                last = error
                continue
            self.cache.put(f"{key}.json", {"model": model_name, "saved_at": time.time(), "data": data})
            if model_name != primary:
                log.warning("대체 모델 %s로 응답을 받았습니다 (%s)", model_name, purpose)
            return data
        raise self._failure(last)

    # ------------------------------------------------------------ 영상 장면 이해

    def analyze_video(self, video: Path, prompt: str, schema: dict, *, model: str, resolution: str = "low",
                      mode: str = "static", cancel: threading.Event | None = None) -> tuple[list, dict]:
        """영상을 올려 처리가 끝나기를 기다린 뒤 장면 목록(JSON 배열)을 받는다. 올린 파일은 끝나면 지운다.
        resolution: low|medium|high|ultra_high, mode(processing): static|agentic
        처리 대기는 VIDEO_WAIT_SEC까지, 분석 호출은 VIDEO_CALL_TIMEOUT까지 (예전에는 둘 다 끝없이 기다렸다).
        cancel이 서면 처리 대기 중에 멈춘다."""
        self._require()
        client = self._sdk(timeout=None)                  # 업로드는 크기에 따라 오래 걸려 제한하지 않는다
        uploaded = client.files.upload(file=str(video))
        try:
            waited = 0.0
            while not uploaded.state or uploaded.state.name != "ACTIVE":
                if uploaded.state and uploaded.state.name == "FAILED":
                    raise AIError("Gemini 파일 처리 실패")
                if cancel is not None and cancel.is_set():
                    raise Canceled()
                if waited >= VIDEO_WAIT_SEC:
                    raise AIError(f"Gemini 파일 처리가 {VIDEO_WAIT_SEC:.0f}초 안에 끝나지 않았습니다 (Timeout).")
                self._sleep(VIDEO_POLL_SEC)
                waited += VIDEO_POLL_SEC
                uploaded = client.files.get(name=uploaded.name)
            generator = self._sdk(timeout=VIDEO_CALL_TIMEOUT)

            def call() -> tuple[list, dict]:
                if cancel is not None and cancel.is_set():
                    raise Canceled()
                inter = generator.interactions.create(
                    model=model,
                    input=[{"type": "video", "uri": uploaded.uri, "mime_type": uploaded.mime_type,
                            "resolution": resolution, "processing": mode},
                           {"type": "text", "text": prompt}],
                    response_format={"type": "text", "mime_type": "application/json", "schema": schema},
                )
                raw = parse_json(inter.output_text)
                if not isinstance(raw, list):
                    raise ValueError("응답이 JSON 배열이 아님")
                usage = getattr(inter, "usage", None)
                usage = usage.model_dump() if hasattr(usage, "model_dump") else (usage or {})
                self.usage.add(model, _token_count(usage, "total_input_tokens", "input_tokens", "prompt_tokens"),
                               _token_count(usage, "total_output_tokens", "output_tokens", "completion_tokens"))
                return raw, usage

            try:
                return self._attempts(call, "장면 분석", model)
            except Canceled:
                raise
            except Exception as error:
                raise self._failure(error) from error
        finally:
            try:
                client.files.delete(name=uploaded.name)
            except Exception:
                pass

    # ------------------------------------------------------------ 받아쓰기

    def transcribe_audio(self, audio: Path, *, model: str, language: str = "", diarize: bool = False,
                         vocab: list[str] | tuple[str, ...] = ()) -> dict:
        """FLAC 오디오 → generateContent 응답 (audioTranscription: 단어 시각·화자).
        temperature 0이라 같은 입력이면 같은 결과. 설정 이름은 공식 API 스키마 기준
        (wordTimestamp 단어 시각, diarization 화자 구분, customVocabulary 고유명사 힌트, mode VERBATIM)."""
        import httpx

        self._require()
        cfg: dict = {"wordTimestamp": True, "mode": "VERBATIM"}
        if language:
            cfg["languageCodes"] = [language]
        if diarize:
            cfg["diarization"] = True
        words = [v.strip() for v in vocab if v.strip()]
        if words:
            cfg["customVocabulary"] = words
        body = {"contents": [{"role": "user", "parts": [{"inline_data": {
                    "mime_type": "audio/flac", "data": base64.b64encode(audio.read_bytes()).decode()}}]}],
                "generationConfig": {"temperature": 0, "audioTranscriptionConfig": cfg}}

        def call() -> dict:
            r = httpx.post(REST_URL.format(model=model), headers={"x-goog-api-key": self.settings.api_key or ""},
                           json=body, timeout=600)
            if r.status_code != 200:
                try:
                    err = r.json().get("error", {})
                    message, details = err.get("message", ""), err.get("details") or []
                except ValueError:
                    message, details = r.text[:300], []
                info = quota_info(details, message) if r.status_code == 429 else None
                if info is not None:     # 어느 한도(quota metric)·얼마 뒤 다시(retryDelay)인지 본문 그대로 남긴다
                    log.warning("Gemini 받아쓰기 429 본문: message=%s details=%s", message,
                                json.dumps(details, ensure_ascii=False)[:3000])
                summary = quota_summary(info)
                error = AIError(f"Gemini 오류 {r.status_code}{f' [{summary}]' if summary else ''}: {message}")
                error.status_code = r.status_code
                if info is not None:
                    error.quota = info
                raise error
            data = r.json()
            meta = data.get("usageMetadata") or {}
            self.usage.add(model, _token_count(meta, "promptTokenCount"), _token_count(meta, "candidatesTokenCount"))
            return data

        try:
            return self._attempts(call, "받아쓰기", model, quota_retries=QUOTA_RETRIES)
        except Canceled:                 # 한도 대기 중 취소
            raise
        except Exception as error:
            raise self._failure(error) from error
