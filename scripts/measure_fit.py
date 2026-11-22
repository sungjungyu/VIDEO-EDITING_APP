"""분량 오차·말 잘림 측정 (실행 중인 서버 API, 화면 없이).

    python scripts/measure_fit.py raw_clips_old/IMG_4267.MOV raw_clips_old/IMG_4254.MOV --targets 20 30 45

A. 서버 분량 맞추기 (POST /select mode=auto, Beat 단위 DP, 허용 ±5%): 목표마다 계획 길이·오차·말 잘림
B. 화면 흐름 (selection.mode="ranges", 켠 L4 그대로): 모든 L4 / 하나 걸러 켬의 말 잘림 (목표 = 켠 L4 합)
말 잘림 = GET /projects/{id}/metrics 의 word_cuts (남긴 구간 경계가 단어 중간에 걸린 곳의 수, 0이 정상).
분석·트리는 같은 영상이면 캐시(0원). /select는 장면 점수용 Gemini 호출이 목표마다 1번(작음).
결과는 표로, 원자료는 local_results/measure/fit_<시각>.json.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import datetime
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).parent))


def wait_job(api: httpx.Client, job: dict) -> dict:
    while job["status"] not in ("done", "failed", "canceled"):
        time.sleep(1.5)
        job = api.get(f"/jobs/{job['job_id']}").raise_for_status().json()
    return job


def l4_nodes(tree: list[dict]) -> list[dict]:
    out = []
    for n in tree:
        out += [n] if n["level"] == 4 else l4_nodes(n.get("children", []))
    return out


def prepare(api: httpx.Client, files: list[Path]) -> tuple[str, list[dict], float]:
    pid = api.post("/projects", json={"name": "분량·말 잘림 측정"}).raise_for_status().json()["project_id"]
    handles = [("files", (f.name, open(f, "rb"), "application/octet-stream")) for f in files]
    try:
        up = api.post(f"/projects/{pid}/clips", files=handles, timeout=None).raise_for_status().json()
    finally:
        for _, (_, fh, _) in handles:
            fh.close()
    api.patch(f"/projects/{pid}", json={"timeline": [c["clip_id"] for c in up["clips"]]}).raise_for_status()
    job = wait_job(api, api.post(f"/projects/{pid}/analyze", json={"profile": {}}).raise_for_status().json())
    if job["status"] != "done":
        raise SystemExit(job.get("error"))
    u = job["metrics"].get("ai_usage", {})
    tree = api.get(f"/projects/{pid}/tree", params={"ai": "true"}).raise_for_status().json()
    source = api.get(f"/projects/{pid}/metrics").raise_for_status().json()["source_sec"]
    print(
        f"{', '.join(f.name for f in files)}: 프로젝트 {pid} · 원본 {source}초 · 분석 Gemini {u.get('requests')}회 "
        f"(캐시 {u.get('cache_hits')}) · 트리 {tree['meta']['source']} L4 {tree['meta']['counts']['l4']}개"
    )
    return pid, l4_nodes(tree["tree"]), source


def server_dp(api: httpx.Client, pid: str, target: float) -> dict:
    t0 = time.time()
    view = api.post(f"/projects/{pid}/select", json={"mode": "auto", "target_sec": target}).raise_for_status().json()
    m = api.get(f"/projects/{pid}/metrics").raise_for_status().json()
    plan = view["plan"]
    return {
        "kind": "서버 DP (Beat)",
        "target": target,
        "plan_sec": plan["duration"],
        "error_sec": round(plan["duration"] - target, 2),
        "error_pct": round((plan["duration"] / target - 1) * 100, 1),
        "within_5pct": abs(plan["duration"] / target - 1) <= 0.05,
        "word_cuts": m["word_cuts"],
        "beats": len(plan["selection"]["beat_ids"]),
        "engine": view["engine"],
        "warnings": view["warnings"],
        "sec": round(time.time() - t0, 1),
    }


def ranges_flow(api: httpx.Client, pid: str, name: str, units: list[dict]) -> dict:
    target = round(sum(u["end"] - u["start"] for u in units), 2)
    plan = (
        api.put(
            f"/projects/{pid}/plan",
            json={
                "selection": {
                    "mode": "ranges",
                    "target_sec": target,
                    "ranges": [
                        {"clip_id": u["clip_id"], "start": u["clip_start"], "end": u["clip_end"], "id": u["id"]}
                        for u in units
                    ],
                }
            },
        )
        .raise_for_status()
        .json()["plan"]
    )
    m = api.get(f"/projects/{pid}/metrics").raise_for_status().json()
    return {
        "kind": f"화면 ranges ({name})",
        "target": target,
        "plan_sec": plan["duration"],
        "error_sec": round(plan["duration"] - target, 2),
        "error_pct": round((plan["duration"] / target - 1) * 100, 1),
        "within_5pct": abs(plan["duration"] / target - 1) <= 0.05,
        "word_cuts": m["word_cuts"],
        "beats": None,
        "engine": "-",
        "warnings": plan.get("warnings", []),
        "sec": None,
    }


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("videos", nargs="+", type=Path)
    ap.add_argument("--targets", nargs="+", type=float, default=[20, 30, 45])
    ap.add_argument("--server", default="http://127.0.0.1:8000")
    args = ap.parse_args()

    with httpx.Client(base_url=args.server + "/api", timeout=600) as api:
        pid, units, source = prepare(api, [p.resolve() for p in args.videos])
        before = api.get(f"/projects/{pid}/jobs").raise_for_status().json()
        rows = [server_dp(api, pid, t) for t in args.targets]
        rows += [ranges_flow(api, pid, "모든 L4", units), ranges_flow(api, pid, "하나 걸러", units[::2])]

    print("\n| 방식 | 목표 | 계획 길이 | 목표 대비 오차 | ±5% 안 | 말 잘림 | 고른 Beat | 엔진 | 경고 |")
    print("| --- | --- | --- | --- | --- | --- | --- | --- | --- |")
    for r in rows:
        print(
            f"| {r['kind']} | {r['target']}초 | {r['plan_sec']}초 | {r['error_sec']:+}초 ({r['error_pct']:+}%) | "
            f"{'예' if r['within_5pct'] else '아니오'} | {r['word_cuts']} | "
            f"{r['beats'] if r['beats'] is not None else '-'} | "
            f"{r['engine']} | {'; '.join(r['warnings'])[:80] or '-'} |"
        )
    out_dir = Path("local_results/measure")
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"fit_{datetime.now():%Y%m%d_%H%M%S}.json"
    out.write_text(
        json.dumps(
            {
                "project_id": pid,
                "files": [str(f) for f in args.videos],
                "source_sec": source,
                "rows": rows,
                "jobs_before": len(before),
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"\n원자료: {out}")


if __name__ == "__main__":
    main()
