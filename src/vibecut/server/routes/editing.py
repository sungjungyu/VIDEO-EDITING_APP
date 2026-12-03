"""분석·편집 계획 API: 분석 작업, 분석 결과, 편집 계획 읽기·고치기, 장면 선택(AI 가편집), 수정 요청,
검수한 결과를 평가용 정답으로 저장."""

from __future__ import annotations

import time

from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool

from ...ai.client import Usage
from ...domain.models import SelectRun
from ...errors import BadRequest, NotFound
from ...services import bench as bench_service
from ...services import editing as editing_service
from ...services import tree as tree_service
from ...services.analysis import run_analysis
from ...storage.bench import BenchStore
from ..deps import state
from ..schemas import AnalyzeRequest, BenchCaseRequest, LinesPatch, PlanUpdate, ReviseRequest, SelectRequest
from ..views import plan_view

router = APIRouter()


# ---------------------------------------------------------------- 분석

@router.post("/projects/{project_id}/analyze")
def analyze(request: Request, project_id: str, body: AnalyzeRequest) -> dict:
    app = state(request)
    if not app.store.get(project_id).timeline:
        raise BadRequest("타임라인에 클립이 없습니다. 클립을 타임라인에 올린 뒤 분석하세요.")
    with app.store.lock(project_id):
        running = app.jobs.active(project_id, "analyze")
        if running is not None:
            return running.model_dump()
        job = app.jobs.submit("analyze", project_id, run_analysis, app.store, app.settings, project_id, body.profile,
                              app.ai)
        return job.model_dump()


@router.get("/projects/{project_id}/analysis")
def get_analysis(request: Request, project_id: str) -> dict:
    store = state(request).store
    store.get(project_id)
    analysis = store.load_analysis(project_id)
    if analysis is None:
        raise NotFound("아직 분석하지 않았습니다.")
    return analysis.model_dump()


@router.get("/projects/{project_id}/tree")
def get_tree(request: Request, project_id: str, ai: bool = False) -> dict:
    """4단 트리 (장소·세션 → 행동 흐름 → 세부 행동 → 장면). 처음 요청할 때 만들어 저장한다.
    기본: 저장된 AI 트리가 있으면 그것, 없으면 규칙 트리. ai=true: AI 트리를 만든다 (유료 Gemini, 몇 분)."""
    app = state(request)
    return tree_service.get_tree(app.store, project_id, app.ai, ai=ai)


# ---------------------------------------------------------------- 편집 계획

@router.get("/projects/{project_id}/plan")
def get_plan(request: Request, project_id: str) -> dict:
    app = state(request)
    return plan_view(app, *editing_service.current_plan(app.store, project_id))


@router.put("/projects/{project_id}/plan")
def put_plan(request: Request, project_id: str, body: PlanUpdate) -> dict:
    app = state(request)
    project, plan = editing_service.update_plan(app.store, project_id, body.selection, body.lines, body.styles,
                                                body.output, body.options, body.music)
    return plan_view(app, project, plan)


@router.patch("/projects/{project_id}/plan/lines")
def patch_lines(request: Request, project_id: str, body: LinesPatch) -> dict:
    app = state(request)
    return plan_view(app, *editing_service.patch_lines(app.store, project_id, body.changes))


@router.post("/projects/{project_id}/select")
async def select(request: Request, project_id: str, body: SelectRequest) -> dict:
    app = state(request)
    usage = Usage()            # 이 요청의 Gemini 사용량만 따로 모아 돌려준다 (화면 비용 표시: 장면 점수)
    client = app.ai.with_usage(usage) if app.ai is not None else None
    started = time.perf_counter()
    project, plan, engine, warnings = await run_in_threadpool(
        editing_service.select, app.store, client, project_id, body.mode, body.target_sec, body.user_prompt,
        body.locked_ids, body.beat_ids, body.profile)
    if body.mode == "auto":    # 어느 브라우저에서 열어도 장면 선택 비용·시간이 보이게 프로젝트에 남긴다 (12-04)
        run = SelectRun(engine=engine, target_sec=body.target_sec, usage=usage.to_dict(),
                        elapsed_sec=round(time.perf_counter() - started, 2))
        project = app.store.update(project_id, lambda p: p.select_runs.append(run))
    view = plan_view(app, project, plan)
    view.update({"engine": engine, "warnings": warnings, "ai_usage": usage.to_dict()})
    return view


@router.post("/projects/{project_id}/revise")
async def revise(request: Request, project_id: str, body: ReviseRequest) -> dict:
    app = state(request)
    project, plan, message, changed, engine = await run_in_threadpool(
        editing_service.revise, app.store, app.ai, project_id, body.instruction, body.profile)
    view = plan_view(app, project, plan)
    view.update({"message": message, "changed": changed, "engine": engine})
    return view


# ---------------------------------------------------------------- 평가용 정답 (v4 T1)

@router.get("/projects/{project_id}/bench-case")
def get_bench_case(request: Request, project_id: str) -> dict:
    """이 프로젝트를 이미 정답으로 저장했는지 (없으면 saved=false)."""
    app = state(request)
    case = BenchStore(app.settings.data_dir).find_by_project(project_id)
    return {"saved": case is not None, **(bench_service.case_summary(case) if case else {})}


@router.post("/projects/{project_id}/bench-case")
def save_bench_case(request: Request, project_id: str, body: BenchCaseRequest) -> dict:
    """지금 화면의 살림/뺌을 정답으로 저장 (같은 프로젝트면 덮어쓴다)."""
    app = state(request)
    case = bench_service.save_case(app.store, BenchStore(app.settings.data_dir), project_id, body.name,
                                   body.person, body.split, body.profile)
    return {"saved": True, **bench_service.case_summary(case)}
