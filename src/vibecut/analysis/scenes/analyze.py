"""장면 분석 (클립 하나): 엔진 고르기·대체·캐시.

    gemini : 영상 이해 (scenes.gemini) — 키가 있고 live일 때
    local  : 화면 변화 감지 (scenes.local) — 오프라인·키 없음·Gemini 실패 시
같은 파일·모델이면 캐시를 쓴다 (data/cache/scenes).
"""

from __future__ import annotations

import logging
import threading
from pathlib import Path

from ...ai.client import GeminiClient
from ...errors import Canceled
from ...settings import Settings
from ...storage.cache import JsonCache
from .gemini import SceneOptions, chunk_bounds, describe_scenes_chunked
from .local import MIN_SCENE_SEC, local_scenes

log = logging.getLogger("vibecut.analysis.scenes")


def gemini_cache_name(sha1: str, model: str, chunk_sec: float = 0.0) -> str:
    """조각으로 나눠 분석한 결과는 _c{조각 초}를 붙여 통째 분석 캐시와 섞이지 않게 한다."""
    suffix = f"_c{chunk_sec:g}" if chunk_sec > 0 else ""
    return f"{sha1[:20]}_gemini_{model}{suffix}.json"


def local_cache_name(sha1: str) -> str:
    return f"{sha1[:20]}_local_{MIN_SCENE_SEC}.json"


def analyze_clip_scenes(video: Path, sha1: str, duration: float, settings: Settings, cache_dir: Path,
                        work_dir: Path, prev_summary: str = "", known_people: str = "",
                        cancel: threading.Event | None = None, client: GeminiClient | None = None) -> dict:
    """{"scenes": [...클립 초 dict], "engine": ..., "warnings": [...], "usage": {...}}"""
    cache = JsonCache(cache_dir)
    warnings: list[str] = []
    model = settings.models.scenes
    if client is not None and settings.ai_live and settings.scene_engine in ("auto", "gemini"):
        chunked = len(chunk_bounds(duration, settings.scene_chunk_sec)) > 1
        name = gemini_cache_name(sha1, model, settings.scene_chunk_sec if chunked else 0.0)
        cached = cache.get(name)
        if cached is not None:
            return {"scenes": cached, "engine": f"gemini:{model}", "warnings": [], "usage": {}}
        try:
            work_dir.mkdir(parents=True, exist_ok=True)
            options = SceneOptions(model=model, chunk_sec=settings.scene_chunk_sec)
            scenes, usage, chunk_warnings = describe_scenes_chunked(
                client, video, work_dir / f"{video.stem}_{options.height}p.mp4", duration, options,
                prev_summary, known_people, cancel)
            if not chunk_warnings:                  # 실패한 조각이 있으면 저장하지 않는다 (다음에 다시 시도)
                cache.put(name, scenes)
            return {"scenes": scenes, "engine": f"gemini:{model}", "warnings": chunk_warnings, "usage": usage}
        except Canceled:
            raise
        except Exception as error:
            log.warning("Gemini 장면 분석 실패: %s", str(error)[:300])
            warnings.append(f"Gemini 영상 분석 실패 → 화면 변화 감지로 대신합니다: {str(error)[:150]}")
    name = local_cache_name(sha1)
    scenes = cache.get(name)
    if scenes is None:
        scenes = local_scenes(video, duration, cancel=cancel)
        cache.put(name, scenes)
    return {"scenes": scenes, "engine": "local", "warnings": warnings, "usage": {}}
