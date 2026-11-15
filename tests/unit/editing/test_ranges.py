"""selection.mode = "ranges": 시간 구간을 직접 골라 계획을 만든다 (화면 4단 트리 L4 → 렌더).

입력은 골든 스냅샷과 같은 클립 2개·문장 10개(컷 판단 포함)."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from tests.regression.snapshot import inputs
from vibecut.domain.models import EditPlan, Selection, TimeRange
from vibecut.editing.planner import compile_plan
from vibecut.errors import BadRequest
from vibecut.server.app import create_app
from vibecut.services.editing import normalize_ranges
from vibecut.settings import load_settings


def plan_with(selection: Selection) -> EditPlan:
    analysis, clips = inputs()
    return compile_plan(EditPlan(selection=selection), clips, analysis)


def keep_tuples(plan: EditPlan) -> list[tuple]:
    return [(k.clip_id, k.start, k.end) for k in plan.keep]


def test_whole_clip_ranges_equal_mode_all():
    _, clips = inputs()
    whole = Selection(mode="ranges", ranges=[TimeRange(clip_id=c.clip_id, start=0, end=c.duration) for c in clips])
    a, r = plan_with(Selection(mode="all")), plan_with(whole)
    assert keep_tuples(r) == keep_tuples(a) and r.duration == a.duration
    assert [e.text for e in r.events] == [e.text for e in a.events]


def test_alternate_ranges_keep_only_inside_and_still_apply_cut_judgments():
    # c01 0~14초(t0001~t0005)와 c02 10~22초(t0010)만 켬. 경계는 문장 사이 쉼에 둔다
    ranges = [TimeRange(clip_id="c01", start=0.0, end=14.0), TimeRange(clip_id="c02", start=10.0, end=22.0)]
    plan = plan_with(Selection(mode="ranges", ranges=ranges))
    assert plan.keep, plan.warnings
    for k in plan.keep:
        assert any(r.clip_id == k.clip_id and r.start - 1e-6 <= k.start and k.end <= r.end + 1e-6 for r in ranges)
    kept_lines = {e.text for e in plan.events}
    assert "안녕하세요 오늘은 성수동에 왔어요" in kept_lines                 # t0001 남김
    assert all("다시 할게" not in t for t in kept_lines)                     # t0005: 구간 안이지만 컷 판단으로 잘림
    assert all("창가 자리" not in t and "거리를 걸어" not in t for t in kept_lines)   # t0007, t0008: 구간 밖
    assert plan.duration < plan_with(Selection(mode="all")).duration


def test_range_boundary_inside_kept_sentence_extends_to_whole_sentence():
    # t0006(15.0~18.2초, 남김)의 가운데(16.6초)가 구간 안 → 문장 끝까지 넓힌다
    plan = plan_with(Selection(mode="ranges", ranges=[TimeRange(clip_id="c01", start=14.5, end=17.0)]))
    assert any("대박 맛있다" in e.text for e in plan.events)
    assert plan.keep[-1].end >= 18.2


def test_normalize_merges_overlaps_and_orders_by_clip_then_time():
    _, clips = inputs()
    sel = Selection(mode="ranges", ranges=[
        TimeRange(clip_id="c02", start=12, end=16, id="d"),
        TimeRange(clip_id="c01", start=10, end=20, id="b"),
        TimeRange(clip_id="c01", start=0, end=5, id="a"),
        TimeRange(clip_id="c01", start=18, end=25, id="c"),        # b와 겹침 → 합침
        TimeRange(clip_id="c02", start=20, end=24.03, id="e"),     # 클립 길이(24초)를 반올림 차이만큼 넘음 → 24로
    ])
    out = normalize_ranges(sel, clips).ranges
    assert [(r.clip_id, r.start, r.end, r.id) for r in out] == [
        ("c01", 0, 5, "a"), ("c01", 10, 25, "b,c"), ("c02", 12, 16, "d"), ("c02", 20, 24.0, "e")]


def test_invalid_ranges():
    _, clips = inputs()
    with pytest.raises(BadRequest, match="타임라인에 없는 클립"):
        normalize_ranges(Selection(mode="ranges", ranges=[TimeRange(clip_id="c09", start=0, end=1)]), clips)
    with pytest.raises(BadRequest, match="클립 길이"):
        normalize_ranges(Selection(mode="ranges", ranges=[TimeRange(clip_id="c01", start=0, end=41)]), clips)
    with pytest.raises(ValidationError):
        TimeRange(clip_id="c01", start=5, end=5)
    with pytest.raises(ValidationError):
        TimeRange(clip_id="c01", start=-1, end=5)


def test_put_plan_ranges_api_saves_normalized_and_rejects_bad_input_with_422(tmp_path):
    analysis, clips = inputs()
    app = create_app(load_settings(data_dir=tmp_path / "data", api_key=None, ai_mode="offline"))
    with TestClient(app, base_url="http://127.0.0.1") as client:
        store = app.state.vibecut.store
        pid = client.post("/api/projects", json={"name": "구간"}).json()["project_id"]

        def add(p):
            p.clips += clips
            p.timeline += [c.clip_id for c in clips]
        store.update(pid, add)
        store.save_analysis(pid, analysis)

        body = {"selection": {"mode": "ranges", "ranges": [
            {"clip_id": "c02", "start": 10, "end": 22, "id": "s3"},
            {"clip_id": "c01", "start": 0, "end": 14, "id": "s1"}]}}
        view = client.put(f"/api/projects/{pid}/plan", json=body).json()
        assert [r["id"] for r in view["plan"]["selection"]["ranges"]] == ["s1", "s3"]     # 클립 순으로 정리
        assert 0 < view["plan"]["duration"] < 36
        again = client.get(f"/api/projects/{pid}/plan").json()["plan"]
        assert again["selection"]["mode"] == "ranges" and again["duration"] == view["plan"]["duration"]

        for bad in ({"clip_id": "c09", "start": 0, "end": 1},     # 없는 클립 (서비스 검사)
                    {"clip_id": "c01", "start": 0, "end": 99},    # 클립 길이 초과
                    {"clip_id": "c01", "start": 5, "end": 5}):    # start ≥ end (모델 검사)
            r = client.put(f"/api/projects/{pid}/plan", json={"selection": {"mode": "ranges", "ranges": [bad]}})
            assert r.status_code == 422, (bad, r.text)
