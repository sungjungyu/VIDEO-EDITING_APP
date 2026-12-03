// 편집 화면 "가편집 요약" 카드 숫자 (12-04). 실제 결과에서 나온 값만 쓰고, 없으면 null(화면에 "기록 없음").
//   render  : 프로젝트 renders[0] (duration, elapsed_sec)
//   plan    : 편집 계획 (selection.mode, target_sec, beat_ids, reasons)
//   metrics : GET /metrics (source_sec, lines, lines_cut, word_cuts)
//   treeMeta: 트리 meta (counts l1~l4, elapsed_sec, ai_usage)
//   blocks  : sceneBlocks 결과 (path[0] = L1, pieces = 렌더 조각)
//   request : S2 요청 { one_line, intent, target_sec }
//   stages  : 분석 작업 metrics.stages {audio, transcribe_and_scenes, judge, beats} (초)
//   selectUsage: 화면에 쌓인 AI 장면 선택 사용량 (elapsed_sec 포함) 또는 null
//   cost    : combinedCost 결과 { krw, lines } 또는 null
//   aiCalls : 이번 실행 Gemini { requests, cacheHits } (분석+목차+장면 선택 합) — 0회·캐시만이면 "캐시 재사용으로 0원"
//   firstRun: 같은 영상 첫 분석 실측 { sec, krw, source, scope } 또는 null (utils/firstRun.js)
export function buildSummary({ render, plan, metrics, treeMeta, blocks = [], request, stages, selectUsage, cost,
                               aiCalls = null, firstRun = null }) {
  const result = render?.duration ?? null;
  const target = plan?.selection?.target_sec ?? metrics?.target_sec ?? request?.target_sec ?? null;
  const sel = plan?.selection;
  const auto = sel?.mode === 'auto';
  const chosen = new Set(sel?.beat_ids ?? []);
  const must = auto
    ? Object.entries(sel?.reasons ?? {}).filter(([id, r]) => chosen.has(id) && r.includes('요청상 꼭 넣기')).length
    : null;

  const byL1 = new Map();
  for (const b of blocks) {
    const name = b.path?.[0]?.title ?? '(목차 밖)';
    const sec = b.pieces.reduce((s, p) => s + (p.end - p.start), 0);
    byL1.set(name, (byL1.get(name) ?? 0) + sec);
  }

  const analysisSec = stages ? Object.values(stages).reduce((s, v) => s + (v ?? 0), 0) : null;
  return {
    sourceSec: metrics?.source_sec ?? null,
    resultSec: result,
    targetSec: target,
    errorPct: result != null && target ? (result / target - 1) * 100 : null,
    counts: treeMeta?.counts ?? null,
    oneLine: request?.one_line?.trim() || null,
    intent: request?.intent?.trim() || null,
    selectionMode: sel?.mode ?? null,
    mustCount: must,
    byL1: [...byL1.entries()].map(([name, sec]) => ({ name, sec })),
    wordCuts: metrics?.word_cuts ?? null,
    linesCut: metrics?.lines_cut ?? null,
    lines: metrics?.lines ?? null,
    costKrw: cost?.krw ?? null,
    costLines: cost?.lines ?? [],
    cacheOnly: aiCalls != null && aiCalls.requests === 0 && aiCalls.cacheHits > 0,
    firstRun,
    times: [
      ['분석', analysisSec],
      ['목차 정리', treeMeta?.elapsed_sec ?? null],
      ['AI 장면 선택', selectUsage?.elapsed_sec ?? null],
      ['렌더', render?.elapsed_sec ?? null],
    ],
  };
}
