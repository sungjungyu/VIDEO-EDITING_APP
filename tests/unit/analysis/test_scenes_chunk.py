"""장면 분석 조각 나누기 (가짜 Gemini, ffmpeg 없이): 조각 경계, 시각 보정, 경계 합치기, 실패 조각, 캐시 이름."""

from __future__ import annotations

from pathlib import Path

import pytest

from vibecut.analysis.scenes import analyze as analyze_mod
from vibecut.analysis.scenes import gemini as gemini_mod
from vibecut.analysis.scenes.analyze import analyze_clip_scenes, gemini_cache_name
from vibecut.analysis.scenes.gemini import (
    SceneOptions,
    activity_head,
    chunk_bounds,
    describe_scenes_chunked,
    join_chunks,
    scene_prompt,
)
from vibecut.errors import AIError
from vibecut.settings import load_settings


def scene(start, end, place, activity="걷기", **extra):
    return {"start": start, "end": end, "place": place, "activity": activity, "people": extra.get("people", ""),
            "background_people": False, "event": extra.get("event", ""), "mood": "", "summary": f"{place} 요약"}


class FakeClient:
    """조각마다 정해 둔 응답을 돌려준다. Exception이면 그 조각은 실패."""

    def __init__(self, replies):
        self.replies = list(replies)
        self.prompts: list[str] = []
        self.videos: list[Path] = []

    def analyze_video(self, video, prompt, schema, *, model, resolution="low", mode="static", cancel=None):
        self.prompts.append(prompt)
        self.videos.append(Path(video))
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply, {"input_tokens": 100}


@pytest.fixture
def lowres_calls(monkeypatch):
    calls = []
    monkeypatch.setattr(gemini_mod, "make_lowres", lambda src, dst, height, start=None, length=None:
                        calls.append((Path(dst).name, start, length)))
    return calls


OPTS = SceneOptions(model="m", chunk_sec=300.0)


# ---------------------------------------------------------------- chunk_bounds

def test_chunk_bounds_one_hour_gives_twelve_chunks_and_absorbs_short_tail():
    b = chunk_bounds(3588.03, 300)
    assert len(b) == 12
    assert b[0] == (0.0, 300.0) and b[-1] == (3300.0, 3588.03)
    assert all(en - st == 300 for st, en in b[:-1])


def test_chunk_bounds_short_or_off_is_one_piece():
    assert chunk_bounds(320, 300) == [(0.0, 320)]          # 300 + 30초 이하
    assert chunk_bounds(3600, 0) == [(0.0, 3600)]          # 0이면 통째로
    assert chunk_bounds(720, 300) == [(0.0, 300.0), (300.0, 600.0), (600.0, 720)]
    assert chunk_bounds(620, 300) == [(0.0, 300.0), (300.0, 620)]   # 마지막 20초는 앞에 붙음


# ---------------------------------------------------------------- 지시문

def test_whole_clip_prompt_has_no_chunk_text():
    p = scene_prompt(42.5, 10.0, "카페: 주문한다", "빨간 후드")
    assert "조각" not in p and "{" not in p.split("JSON 배열만")[0]


def test_chunk_prompt_mentions_offset_and_places():
    p = scene_prompt(300, 10.0, "방: 정리", "회색 티", chunk_start=600, total=3588, known_places="실내 방, 욕실")
    assert "10:00부터 이어지는 조각" in p
    assert "실내 방, 욕실" in p and "회색 티" in p
    assert "공간이 다르면 새 라벨" in p and "뭉뚱그린 이름은 쓰지 말고" in p


# ---------------------------------------------------------------- join_chunks

def test_join_merges_same_place_across_seam_and_keeps_different_split():
    parts = [(0.0, [scene(0, 200, "실내 방"), scene(200, 300, "욕실", "양치")]),
             (300.0, [scene(0, 120, "욕실", "양치", event="거울"), scene(120, 300, "야외 길거리")]),
             (600.0, [scene(0, 120, "실내 방")])]
    scenes, seams = join_chunks(parts, 10.0)
    assert [(s["start"], s["end"], s["place"]) for s in scenes] == [
        (0, 200, "실내 방"), (200, 420, "욕실"), (420, 600, "야외 길거리"), (600, 720, "실내 방")]
    assert scenes[1]["event"] == "거울"
    assert [s["merged"] for s in seams] == [True, False]
    assert seams[1] == {"at": 600.0, "merged": False, "before": "야외 길거리 · 걷기", "after": "실내 방 · 걷기"}


def test_activity_head():
    assert activity_head("양치질하기") == activity_head("양치질과 그루밍") == "양치질"
    assert activity_head("냉장고 열기") == "냉장고"
    assert activity_head("옷 갈아입기") == ""            # 한 글자 핵심어는 비교하지 않음
    assert activity_head("") == ""


def test_join_merges_same_place_when_activity_head_matches():
    """12분 확인(12-03) 10:00 경계: 욕실 양치가 활동 이름만 달라 나뉘던 것"""
    parts = [(0.0, [scene(0, 300, "욕실", "양치질하기")]), (300.0, [scene(0, 120, "욕실", "양치질과 그루밍")])]
    scenes, seams = join_chunks(parts, 10.0)
    assert [(s["start"], s["end"], s["activity"]) for s in scenes] == [(0, 420, "양치질하기")]
    assert seams[0]["merged"] is True


@pytest.mark.parametrize("before, after", [
    (("방", "방 정리 및 물건 구경하기"), ("방", "잡지 및 카메라 구경하기")),   # 같은 장소, 다른 행동
    (("주방", "냉장고 열기"), ("욕실", "냉장고 열기")),                        # 활동이 같아도 장소가 다름
    (("방", "옷 갈아입기"), ("방", "옷 정리하기")),                            # 핵심어가 한 글자면 합치지 않음
])
def test_join_keeps_real_changes_split(before, after):
    parts = [(0.0, [scene(0, 300, *before)]), (300.0, [scene(0, 120, *after)])]
    scenes, seams = join_chunks(parts, 10.0)
    assert len(scenes) == 2 and seams[0]["merged"] is False


def test_join_absorbs_short_piece_at_seam():
    parts = [(0.0, [scene(0, 300, "실내 방")]), (300.0, [scene(0, 4, "현관"), scene(4, 300, "야외")])]
    scenes, seams = join_chunks(parts, 10.0)
    assert [(s["start"], s["end"], s["place"]) for s in scenes] == [(0, 304, "실내 방"), (304, 600, "야외")]
    assert seams[0]["merged"] is True


# ---------------------------------------------------------------- describe_scenes_chunked

def test_chunked_calls_in_order_and_shifts_times(lowres_calls, tmp_path):
    client = FakeClient([[scene(0, 300, "실내 방", people="회색 티")],
                         [scene(0, 150, "실내 방"), scene(150, 300, "야외 길거리")],
                         [scene(0, 120, "야외 길거리")]])
    scenes, usage, warnings = describe_scenes_chunked(client, Path("v.mp4"), tmp_path / "v_360p.mp4", 720, OPTS)
    assert warnings == []
    assert [(s["start"], s["end"], s["place"]) for s in scenes] == [(0, 450, "실내 방"), (450, 720, "야외 길거리")]
    assert lowres_calls == [("v_360p_0-300.mp4", 0.0, 300.0), ("v_360p_300-600.mp4", 300.0, 300.0),
                            ("v_360p_600-720.mp4", 600.0, 120)]
    assert len(usage["chunks"]) == 3 and [s["merged"] for s in usage["seams"]] == [True, True]
    # 앞 조각의 장소·인물·요약이 다음 조각 지시문에
    assert "실내 방" in client.prompts[1] and "회색 티" in client.prompts[1] and "5:00부터" in client.prompts[1]
    assert "야외 길거리" in client.prompts[2]


def test_failed_chunk_becomes_one_placeholder_and_rest_continues(lowres_calls, tmp_path):
    client = FakeClient([[scene(0, 300, "실내 방")], RuntimeError("429"), [scene(0, 120, "실내 방")]])
    scenes, _, warnings = describe_scenes_chunked(client, Path("v.mp4"), tmp_path / "v_360p.mp4", 720, OPTS)
    assert len(warnings) == 1 and "5:00~10:00" in warnings[0]
    assert [(s["start"], s["end"], s.get("flag")) for s in scenes] == [
        (0, 300, None), (300, 600, "error"), (600, 720, None)]


def test_all_chunks_failed_raises(lowres_calls, tmp_path):
    client = FakeClient([RuntimeError("x"), RuntimeError("y")])
    with pytest.raises(AIError):
        describe_scenes_chunked(client, Path("v.mp4"), tmp_path / "v_360p.mp4", 620, OPTS)


def test_short_clip_sends_whole_clip_with_old_prompt(lowres_calls, tmp_path):
    client = FakeClient([[scene(0, 42.5, "카페")]])
    scenes, _, warnings = describe_scenes_chunked(client, Path("v.mp4"), tmp_path / "v_360p.mp4", 42.5, OPTS)
    assert len(client.prompts) == 1 and client.prompts[0] == scene_prompt(42.5, 10.0, "", "")
    assert lowres_calls == [("v_360p.mp4", None, None)]
    assert scenes[0]["end"] == 42.5 and warnings == []


# ---------------------------------------------------------------- 캐시

def test_cache_name_keeps_old_name_when_not_chunked():
    assert gemini_cache_name("a" * 40, "m") == "a" * 20 + "_gemini_m.json"
    assert gemini_cache_name("a" * 40, "m", 300.0) == "a" * 20 + "_gemini_m_c300.json"


def _settings(tmp_path):
    return load_settings(root_dir=tmp_path, api_key="test-key", ai_mode="live", scene_engine="gemini",
                         scene_chunk_sec=300.0)


def test_analyze_saves_chunked_cache_only_when_all_chunks_ok(monkeypatch, tmp_path):
    replies = {"ok": [[scene(0, 300, "방")], [scene(0, 320, "방")]],
               "bad": [[scene(0, 300, "방")], RuntimeError("429")]}
    monkeypatch.setattr(gemini_mod, "make_lowres", lambda *a, **k: None)
    for kind, sha in (("ok", "1" * 40), ("bad", "2" * 40)):
        r = analyze_clip_scenes(Path("v.mp4"), sha, 620, _settings(tmp_path), tmp_path / "cache", tmp_path / "w",
                                client=FakeClient(replies[kind]))
        assert r["engine"] == "gemini:gemini-3.5-flash-lite"
        saved = (tmp_path / "cache" / gemini_cache_name(sha, "gemini-3.5-flash-lite", 300)).exists()
        assert saved is (kind == "ok")
        assert bool(r["warnings"]) is (kind == "bad")


def test_analyze_short_clip_uses_old_cache_name(monkeypatch, tmp_path):
    monkeypatch.setattr(gemini_mod, "make_lowres", lambda *a, **k: None)
    analyze_clip_scenes(Path("v.mp4"), "3" * 40, 42.5, _settings(tmp_path), tmp_path / "cache", tmp_path / "w",
                        client=FakeClient([[scene(0, 42.5, "카페")]]))
    assert (tmp_path / "cache" / gemini_cache_name("3" * 40, "gemini-3.5-flash-lite")).exists()
    assert analyze_mod.chunk_bounds(42.5, 300) == [(0.0, 42.5)]
