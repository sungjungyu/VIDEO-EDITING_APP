"""렌더 연결 확인 (화면 없이 서버 API로): 트리 L4 선택 → Beat로 바꿈 → 계획 → 렌더 → 결과 길이.

    python scripts/measure_render.py raw_clips_old/IMG_4267.MOV raw_clips_old/IMG_4254.MOV

L4 → Beat 변환 (화면 방식 (가)와 같은 규칙): 켜진 L4와 시간이 절반 이상 겹치는 Beat를 고른다.
시나리오: 모든 L4 켬 / L4를 하나 걸러 켬. 각 시나리오마다
    목표 = 켠 L4 길이 합 → Beat 합(변환 경계 차이) → 계획 길이(컷 판단·쉼 줄이기 뒤) → 렌더 길이
결과는 화면에 표로, local_results/measure/render_<시각>.json 에 원자료로 남긴다. 렌더는 로컬 ffmpeg라 Gemini 비용 없음.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import datetime
from pathlib import Path

import httpx

OVERLAP_RATIO = 0.5     # Beat 길이의 이만큼 이상이 켜진 L4와 겹치면 고른다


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


def union(ranges: list[tuple[float, float]]) -> list[tuple[float, float]]:
    out: list[list[float]] = []
    for s, e in sorted(ranges):
        if out and s <= out[-1][1] + 1e-6:
            out[-1][1] = max(out[-1][1], e)
        else:
            out.append([s, e])
    return [(s, e) for s, e in out]


def length(ranges) -> float:
    return sum(e - s for s, e in ranges)


def intersect_len(a, b) -> float:
    total = 0.0
    for s1, e1 in a:
        for s2, e2 in b:
            total += max(0.0, min(e1, e2) - max(s1, s2))
    return total


def l4_to_beats(enabled: list[dict], beats: list[dict]) -> list[str]:
    """켜진 L4(클립 초 clip_start~clip_end)와 절반 이상 겹치는 Beat id."""
    chosen = []
    for b in beats:
        dur = b["end"] - b["start"]
        if dur <= 0:
            continue
        ov = sum(max(0.0, min(b["end"], u["clip_end"]) - max(b["start"], u["clip_start"]))
                 for u in enabled if u["clip_id"] == b["clip_id"])
        if ov >= OVERLAP_RATIO * dur:
            chosen.append(b["beat_id"])
    return chosen


def boundary_diff(enabled: list[dict], beats: list[dict], chosen: list[str]) -> dict:
    """클립마다 켠 L4 구간과 고른 Beat 구간을 비교: 더해진 초(Beat에만), 빠진 초(L4에만)."""
    by_id = {b["beat_id"]: b for b in beats}
    added = dropped = 0.0
    for clip in {u["clip_id"] for u in enabled} | {by_id[c]["clip_id"] for c in chosen}:
        l4 = union([(u["clip_start"], u["clip_end"]) for u in enabled if u["clip_id"] == clip])
        bt = union([(by_id[c]["start"], by_id[c]["end"]) for c in chosen if by_id[c]["clip_id"] == clip])
        both = intersect_len(l4, bt)
        added += length(bt) - both
        dropped += length(l4) - both
    return {"added_sec": round(added, 2), "dropped_sec": round(dropped, 2)}


def scenario(api: httpx.Client, pid: str, name: str, enabled: list[dict], beats: list[dict],
             mode: str = "manual") -> dict:
    """mode manual: L4 → Beat 변환 (가). mode all: Beat 없이 전체 (비교용, 모든 L4를 켰을 때만 의미).
    mode ranges: 켜진 L4의 시간 구간을 그대로 (11-15 결정, 화면과 같은 방식)."""
    target = round(sum(u["end"] - u["start"] for u in enabled), 2)
    chosen = l4_to_beats(enabled, beats) if mode == "manual" else []
    ranges = [{"clip_id": u["clip_id"], "start": u["clip_start"], "end": u["clip_end"], "id": u["id"]}
              for u in enabled] if mode == "ranges" else []
    beat_sec = (round(sum(b["end"] - b["start"] for b in beats if b["beat_id"] in chosen), 2)
                if mode == "manual" else target)    # ranges·all은 변환이 없어 목표와 같다
    diff = boundary_diff(enabled, beats, chosen) if mode == "manual" else {"added_sec": 0.0, "dropped_sec": 0.0}
    view = api.put(f"/projects/{pid}/plan", json={"selection": {
        "mode": mode, "beat_ids": chosen, "ranges": ranges, "target_sec": target}}).raise_for_status().json()
    plan = view["plan"]
    t0 = time.time()
    job = wait_job(api, api.post(f"/projects/{pid}/render", json={"quality": "preview"}).raise_for_status().json())
    render_sec = round(time.time() - t0, 1)
    if job["status"] != "done":
        return {"name": name, "error": job.get("error"), "target": target, "beats": len(chosen)}
    r = job["result"]["render"]          # 프로젝트의 renders 목록은 최신이 앞이라 작업 결과에서 읽는다
    head = api.get(f"/projects/{pid}/renders/{r['file']}", headers={"Range": "bytes=0-0"})
    return {"name": name, "l4_on": len(enabled), "target": target, "beats": len(chosen), "beat_sec": beat_sec,
            **diff, "plan_sec": plan["duration"], "render_sec_len": r["duration"], "render_elapsed": render_sec,
            "render_error_ms": r["error_ms"], "file": r["file"], "file_status": head.status_code,
            "size_mb": round(r["size_bytes"] / 1e6, 2), "issues": [i["message"] for i in view["issues"]][:3],
            "warnings": plan.get("warnings", [])[:3]}


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("videos", nargs="+", type=Path)
    ap.add_argument("--server", default="http://127.0.0.1:8000")
    args = ap.parse_args()

    with httpx.Client(base_url=args.server + "/api", timeout=600) as api:
        pid = api.post("/projects", json={"name": "렌더 확인"}).raise_for_status().json()["project_id"]
        handles = [("files", (f.name, open(f, "rb"), "application/octet-stream")) for f in args.videos]
        try:
            up = api.post(f"/projects/{pid}/clips", files=handles, timeout=None).raise_for_status().json()
        finally:
            for _, (_, fh, _) in handles:
                fh.close()
        api.patch(f"/projects/{pid}", json={"timeline": [c["clip_id"] for c in up["clips"]]}).raise_for_status()
        job = wait_job(api, api.post(f"/projects/{pid}/analyze", json={"profile": {}}).raise_for_status().json())
        usage = job["metrics"].get("ai_usage", {})
        print(f"프로젝트 {pid} · 분석 {job['status']} · "
              f"Gemini {usage.get('requests')}회 (캐시 {usage.get('cache_hits')})")
        if job["status"] != "done":
            raise SystemExit(job.get("error"))
        tree = api.get(f"/projects/{pid}/tree", params={"ai": "true"}).raise_for_status().json()
        analysis = api.get(f"/projects/{pid}/analysis").raise_for_status().json()
        units, beats = l4_nodes(tree["tree"]), analysis["beats"]
        print(f"트리 {tree['meta']['source']} L4 {len(units)}개 · Beat {len(beats)}개 · 원본 "
              f"{sum(c['duration'] for c in analysis['clips']):.1f}초")
        results = [scenario(api, pid, "모든 L4 켬 (ranges)", units, beats, mode="ranges"),
                   scenario(api, pid, "L4 하나 걸러 켬 (ranges)", units[::2], beats, mode="ranges"),
                   scenario(api, pid, "모든 L4 켬 (비교: mode all)", units, beats, mode="all"),
                   scenario(api, pid, "모든 L4 켬 (비교: 가 Beat 변환)", units, beats),
                   scenario(api, pid, "L4 하나 걸러 켬 (비교: 가 Beat 변환)", units[::2], beats)]

    print("\n| 시나리오 | 켠 L4 | 목표(L4 합) | Beat 수·합 | 경계 차이(더해짐/빠짐) | 계획 길이 | 렌더 길이 "
          "| 목표 대비 오차 | 렌더 시간 |")
    print("| --- | --- | --- | --- | --- | --- | --- | --- | --- |")
    for r in results:
        if "error" in r:
            print(f"| {r['name']} | – | {r['target']}초 | {r['beats']} | – | – | **실패: {r['error']}** | – | – |")
            continue
        err = r["render_sec_len"] - r["target"]
        print(f"| {r['name']} | {r['l4_on']} | {r['target']}초 | {r['beats']}개 · {r['beat_sec']}초 | "
              f"+{r['added_sec']} / −{r['dropped_sec']}초 | {r['plan_sec']}초 | {r['render_sec_len']}초 | "
              f"{err:+.1f}초 ({err / r['target'] * 100:+.1f}%) | {r['render_elapsed']}초 |")
    for r in results:
        if "error" not in r:
            print(f"- {r['name']}: 파일 {r['file']} ({r['size_mb']}MB, 받기 {r['file_status']}), "
                  f"렌더-계획 차이 {r['render_error_ms']}ms, 경고 {r['warnings'] or '없음'}")

    out_dir = Path("local_results/measure")
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"render_{datetime.now():%Y%m%d_%H%M%S}.json"
    out.write_text(json.dumps({"project_id": pid, "files": [str(f) for f in args.videos], "results": results},
                              ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n원자료: {out}")


if __name__ == "__main__":
    main()
