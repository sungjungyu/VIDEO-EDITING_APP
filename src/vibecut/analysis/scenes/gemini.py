"""Gemini 영상 이해로 장면 목록 만들기 (조경우).

클립을 저해상도·무음으로 압축해 Gemini에 보내 "장소·활동이 바뀔 때마다 한 항목"인 장면 목록 JSON을 받고,
LLM 출력을 믿지 않고 코드로 정리한다 (clean_scenes). 이전 클립 요약·등장인물 라벨을 다음 클립에 넘겨
클립이 끊겨도 같은 장소·같은 사람으로 판단하게 한다.
"""

from __future__ import annotations

import re
import threading
from dataclasses import dataclass
from pathlib import Path

from ...ai.client import GeminiClient
from ...errors import AIError, Canceled
from ...media.convert import make_lowres

CHUNK_MIN_LAST = 30.0              # 마지막 조각이 이보다 짧으면 앞 조각에 붙인다


@dataclass(frozen=True)
class SceneOptions:
    model: str
    mode: str = "static"           # 영상 처리 방식 (static | agentic)
    resolution: str = "low"        # Gemini가 영상을 볼 해상도 (low | medium | high | ultra_high)
    height: int = 360              # 전처리 세로 해상도
    min_sec: float = 10.0          # 이보다 짧은 장면은 합친다
    chunk_sec: float = 0.0         # 이보다 긴 클립은 이 길이 조각으로 나눠 보낸다 (0이면 통째로)


# response_format에 넘길 JSON 스키마 (Structured outputs). AI 사용량·결과가 이 모양에 달려 있다.
# response_format에 넘길 JSON 스키마 (Structured outputs)
SCENE_SCHEMA = {
    "type": "array",
    "items": {
        "type": "object",
        "required": ["start", "end", "place", "activity", "people", "background_people", "event", "summary"],
        "properties": {
            "start":             {"type": "number"},
            "end":               {"type": "number"},
            "place":             {"type": "string"},
            "activity":          {"type": "string"},
            "people":            {"type": "string"},
            "background_people": {"type": "boolean"},
            "event":             {"type": "string"},
            "mood":              {"type": "string"},
            "summary":           {"type": "string"},
        },
    },
}

PROMPT_TEMPLATE = """당신은 브이로그 영상의 장면 기록자다. 소리는 없고 화면만 본다.
이 클립의 길이는 {duration:.1f}초다.{chunk_note}

[장면을 나누는 기준]
- 장소가 바뀌거나 주된 활동이 바뀔 때 새 장면으로 나눈다.
- 같은 장소·활동에서 카메라 방향(셀카↔풍경)이나 화각만 바뀐 것은 같은 장면이다.
- {min_sec}초 미만의 짧은 변화는 앞 장면에 합친다.

[출력 규칙]
- 클립의 0초부터 {duration:.1f}초까지 빈틈없이, 겹치지 않게 나눈다.
- start, end는 이 클립 시작 기준 초 단위 숫자다.
- place, activity는 짧은 한국어 명사구로 쓴다. (예: "카페 실내", "음료 주문")
- people은 화면에 직접 등장하는 인물만 옷차림·외형 라벨로 쓴다. (예: "빨간 후드 촬영자", "남색 패딩") 아무도 없으면 빈 문자열. 이름 추정이나 얼굴로 신원 판단은 절대 금지.
- 이전 클립 인물과 같은 사람으로 보이면 반드시 같은 라벨을 재사용한다.
- background_people은 배경에 행인·군중이 보이면 true, 없으면 false.
- event는 눈에 띄는 화면 사건이 있으면 쓰고, 없으면 빈 문자열로 둔다.
- mood는 장면 분위기를 한 단어로 쓴다. (예: 차분, 활기, 긴장, 설렘, 무거움) 판단하기 어려우면 빈 문자열로 둔다.
- summary는 그 장면을 한 문장으로 요약한다.

{places_section}[이전 클립 등장인물 라벨]
{known_people}

[이전 클립 요약]
{prev_summary}

JSON 배열만 출력한다. 다른 설명은 쓰지 않는다.
[{{"start": 0, "end": 0, "place": "", "activity": "", "people": "", "background_people": false, "event": "", "mood": "", "summary": ""}}]
"""  # noqa: E501 — 모델에 보내는 문장이라 줄을 나누지 않는다


CHUNK_NOTE = ("\n(긴 원본 영상 {total:.1f}초 중 {start}부터 이어지는 조각이다. "
              "start, end는 이 조각 시작 기준 초로 쓴다. [이전 클립 요약]은 바로 앞 조각의 요약이다.)")
PLACES_SECTION = ("[앞 조각에서 쓴 장소 라벨] 화면에 보이는 공간이 정말 같을 때만 같은 라벨을 다시 쓴다. "
                  "방·주방·욕실·현관·계단·야외처럼 공간이 다르면 새 라벨을 쓴다. "
                  "\"실내 공간\"처럼 뭉뚱그린 이름은 쓰지 말고 어떤 공간인지 구체적으로 쓴다.\n{places}\n\n")


def _clock(sec: float) -> str:
    m, s = divmod(int(round(sec)), 60)
    return f"{m}:{s:02d}"


def scene_prompt(duration: float, min_sec: float, prev_summary: str, known_people: str,
                 chunk_start: float | None = None, total: float | None = None, known_places: str = "") -> str:
    """장면 분석 지시문. chunk_start·total을 주면 긴 영상의 조각용 안내와 앞 조각 장소 라벨을 붙인다
    (주지 않으면 예전과 글자 하나 다르지 않다 — 골든 스냅샷)."""
    chunked = chunk_start is not None and total is not None
    return PROMPT_TEMPLATE.format(
        duration=duration, min_sec=min_sec, prev_summary=prev_summary or "(첫 클립)",
        known_people=known_people or "(없음)",
        chunk_note=CHUNK_NOTE.format(total=total, start=_clock(chunk_start)) if chunked else "",
        places_section=PLACES_SECTION.format(places=known_places or "(없음)") if chunked else "",
    )


def to_seconds(v) -> float:
    """숫자, "MM:SS", "HH:MM:SS"를 모두 초로 바꾼다."""
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip()
    if re.fullmatch(r"\d+(\.\d+)?", s):
        return float(s)
    parts = [float(p) for p in s.split(":")]
    sec = 0.0
    for p in parts:
        sec = sec * 60 + p
    return sec


def clean_scenes(raw: list, duration: float, min_sec: float) -> list:
    """LLM 출력을 믿지 않고 코드로 정리: 범위 자르기, 정렬, 겹침·빈틈 처리, 짧은 장면·같은 장면 합치기."""
    scenes = []
    for s in raw:
        try:
            st, en = to_seconds(s.get("start", 0)), to_seconds(s.get("end", 0))
        except (ValueError, TypeError):
            continue
        st, en = max(0.0, min(st, duration)), max(0.0, min(en, duration))
        if en <= st:
            continue
        scenes.append({
            "start": st, "end": en,
            "place": str(s.get("place", "")).strip(),
            "activity": str(s.get("activity", "")).strip(),
            "people": str(s.get("people", "")).strip(),
            "background_people": bool(s.get("background_people", False)),
            "event": str(s.get("event", "")).strip(),
            "mood": str(s.get("mood", "")).strip(),
            "summary": str(s.get("summary", "")).strip(),
        })
    if not scenes:
        return [{"start": 0.0, "end": duration, "place": "", "activity": "",
                 "people": "", "background_people": False, "event": "", "mood": "",
                 "summary": "(장면 인식 실패)", "flag": "empty"}]

    scenes.sort(key=lambda x: x["start"])
    scenes[0]["start"] = 0.0
    for prev, cur in zip(scenes, scenes[1:]):
        boundary = (prev["end"] + cur["start"]) / 2 if prev["end"] != cur["start"] else cur["start"]
        prev["end"] = cur["start"] = boundary
    scenes[-1]["end"] = duration

    merged = [scenes[0]]
    for cur in scenes[1:]:
        last = merged[-1]
        same = (cur["place"], cur["activity"]) == (last["place"], last["activity"])
        if same or (cur["end"] - cur["start"]) < min_sec:
            last["end"] = cur["end"]
            if cur["event"] and cur["event"] not in last["event"]:
                last["event"] = (last["event"] + "; " + cur["event"]).strip("; ")
        else:
            merged.append(cur)
    return merged


def describe_scenes(client: GeminiClient, video: Path, lowres: Path, duration: float, options: SceneOptions,
                    prev_summary: str = "", known_people: str = "",
                    cancel: threading.Event | None = None) -> tuple[list[dict], dict]:
    """(정리된 장면 목록(클립 초), 사용량). lowres: 압축본을 둘 경로 (이미 있으면 다시 만들지 않는다)."""
    make_lowres(video, lowres, options.height)
    raw, usage = client.analyze_video(lowres, scene_prompt(duration, options.min_sec, prev_summary, known_people),
                                      SCENE_SCHEMA, model=options.model, resolution=options.resolution,
                                      mode=options.mode, cancel=cancel)
    return clean_scenes(raw, duration, options.min_sec), usage


# ---------------------------------------------------------------- 긴 클립: 조각으로 나눠 분석

def chunk_bounds(duration: float, chunk_sec: float, min_last: float = CHUNK_MIN_LAST) -> list[tuple[float, float]]:
    """클립을 chunk_sec 조각으로 나눈다 (클립 안 초). 마지막 조각이 min_last초보다 짧아지면 앞 조각에 붙인다.
    chunk_sec이 0이거나 클립이 chunk_sec + min_last 이하이면 통째로 한 조각."""
    if chunk_sec <= 0:
        return [(0.0, duration)]
    bounds, start = [], 0.0
    while duration - start > chunk_sec + min_last:
        bounds.append((start, start + chunk_sec))
        start += chunk_sec
    bounds.append((start, duration))
    return bounds


def _absorb(last: dict, cur: dict) -> None:
    """cur를 last 뒤에 이어 붙인다 (clean_scenes의 합치기와 같은 규칙: 앞 장면의 설명을 남기고 사건만 더한다)."""
    last["end"] = cur["end"]
    if cur.get("event") and cur["event"] not in last.get("event", ""):
        last["event"] = (last.get("event", "") + "; " + cur["event"]).strip("; ")


_HEAD_SUFFIXES = ("하기", "하며", "하는", "과", "와", "및", "을", "를", "의", "기")


def activity_head(activity: str) -> str:
    """활동의 핵심어: 첫 낱말에서 조사·"하기"를 뗀 것 ("양치질하기"·"양치질과 그루밍" → "양치질"). 2글자 미만이면 ""."""
    words = activity.split()
    head = words[0] if words else ""
    for suffix in _HEAD_SUFFIXES:
        if head.endswith(suffix) and len(head) - len(suffix) >= 2:
            head = head[: -len(suffix)]
            break
    return head if len(head) >= 2 else ""


def _same_across_seam(a: dict, b: dict) -> bool:
    """조각 경계 양쪽이 같은 장면인가: 장소가 같고, 활동이 같거나 활동 핵심어가 같다.
    (조각마다 따로 보니 같은 행동도 "양치질하기"·"양치질과 그루밍"처럼 이름이 조금씩 달라진다)"""
    if a.get("place", "") != b.get("place", ""):
        return False
    if a.get("activity", "") == b.get("activity", ""):
        return True
    head = activity_head(a.get("activity", ""))
    return bool(head) and head == activity_head(b.get("activity", ""))


def join_chunks(parts: list[tuple[float, list[dict]]], min_sec: float) -> tuple[list[dict], list[dict]]:
    """조각별 장면(조각 안 초) → 클립 초로 옮겨 이어 붙인다.
    조각 경계에서 양쪽이 같은 장면(_same_across_seam)이거나 뒤 장면이 min_sec보다 짧으면 하나로 합치고,
    다르면 경계에서 나눈 채 둔다. 실패한 조각(flag)은 합치지 않는다.
    (장면 목록, 경계 기록 [{at, merged, before, after}])"""
    scenes: list[dict] = []
    seams: list[dict] = []
    for offset, part in parts:
        shifted = [{**s, "start": s["start"] + offset, "end": s["end"] + offset} for s in part]
        if scenes and shifted:
            last, cur = scenes[-1], shifted[0]
            key = lambda s: (s.get("place", ""), s.get("activity", ""))  # noqa: E731
            ok = not last.get("flag") and not cur.get("flag")
            merged = ok and (_same_across_seam(last, cur) or cur["end"] - cur["start"] < min_sec)
            seams.append({"at": round(offset, 2), "merged": merged,
                          "before": " · ".join(key(last)), "after": " · ".join(key(cur))})
            if merged:
                _absorb(last, cur)
                shifted = shifted[1:]
        scenes += shifted
    return scenes, seams


def _labels(text: str) -> list[str]:
    return [v.strip() for v in text.split(",") if v.strip()]


def describe_scenes_chunked(client: GeminiClient, video: Path, lowres: Path, duration: float, options: SceneOptions,
                            prev_summary: str = "", known_people: str = "",
                            cancel: threading.Event | None = None) -> tuple[list[dict], dict, list[str]]:
    """(장면 목록(클립 초), 사용량, 경고). 클립이 options.chunk_sec보다 길면 조각마다 Gemini를 순서대로 부른다.
    앞 조각의 요약·장소·인물 라벨을 다음 조각 지시문에 넘겨 같은 장소·사람에 같은 이름을 쓰게 한다.
    한 조각이 실패하면 그 조각만 "(장면 인식 실패)" 장면 하나로 두고 계속하고, 모든 조각이 실패하면 AIError.
    경고가 있으면(실패 조각) 부르는 쪽은 캐시에 저장하지 않는다."""
    bounds = chunk_bounds(duration, options.chunk_sec)
    if len(bounds) == 1:
        scenes, usage = describe_scenes(client, video, lowres, duration, options, prev_summary, known_people, cancel)
        return scenes, usage, []

    parts: list[tuple[float, list[dict]]] = []
    usage: dict = {"chunks": []}
    warnings: list[str] = []
    places: list[str] = []
    people: list[str] = _labels(known_people)
    prev = prev_summary
    for st, en in bounds:
        if cancel is not None and cancel.is_set():
            raise Canceled()
        low = lowres.with_name(f"{lowres.stem}_{st:.0f}-{en:.0f}{lowres.suffix}")
        try:
            make_lowres(video, low, options.height, start=st, length=en - st)
            prompt = scene_prompt(en - st, options.min_sec, prev, ", ".join(people),
                                  chunk_start=st, total=duration, known_places=", ".join(places))
            raw, u = client.analyze_video(low, prompt, SCENE_SCHEMA, model=options.model,
                                          resolution=options.resolution, mode=options.mode, cancel=cancel)
            part = clean_scenes(raw, en - st, options.min_sec)
        except Canceled:
            raise
        except Exception as error:
            warnings.append(f"장면 분석 조각 {_clock(st)}~{_clock(en)} 실패 → 그 구간은 장면 하나로 둡니다: "
                            f"{str(error)[:150]}")
            part = [{"start": 0.0, "end": en - st, "place": "", "activity": "", "people": "",
                     "background_people": False, "event": "", "mood": "", "summary": "(장면 인식 실패)",
                     "flag": "error"}]
            u = {"error": str(error)[:300]}
        usage["chunks"].append({"chunk": [round(st, 2), round(en, 2)], **(u or {})})
        parts.append((st, part))
        good = [s for s in part if not s.get("flag")]
        for target, labels in ((places, [s["place"] for s in good]),
                               (people, [p for s in good for p in _labels(s["people"])])):
            for label in labels:
                if label and label not in target:
                    target.append(label)
            del target[:-30]                        # 지시문이 길어지지 않게 최근 30개만
        if good:
            prev = " / ".join(f"{s['place']}: {s['summary']}" for s in good[-2:])
    if len(warnings) == len(bounds):
        raise AIError("장면 분석 조각이 모두 실패했습니다: " + warnings[-1])
    scenes, usage["seams"] = join_chunks(parts, options.min_sec)
    return scenes, usage, warnings
