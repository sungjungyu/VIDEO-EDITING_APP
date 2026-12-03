// 서버 AI 가편집(POST /select mode=auto)은 Beat 단위로 고르고, S4는 L4(장면) 단위로 켜고 끈다. 둘을 잇는 계산.
//   beats: analysis.beats [{ beat_id, clip_id, start, end (클립 초) }]
//   L4  : 트리 장면 [{ id, clip_id, clip_start, clip_end (클립 초) }]
// 1시간 원본(12-04): Beat 527개 중 429개는 L4 하나 안, 98개는 L4 경계에 걸침(모두 한 L4에 절반 이상)

const ON_SHARE = 0.5;   // L4에 속한 Beat 시간 중 이만큼 이상 골랐으면 그 L4를 켠다

function overlap(b, s) {
  return Math.max(0, Math.min(b.end, s.clip_end) - Math.max(b.start, s.clip_start));
}

/** 장면(L4) 평탄 목록 */
export function flatScenes(tree) {
  const out = [];
  const walk = (n) => (n.level === 'scene' ? out.push(n) : (n.children ?? []).forEach(walk));
  (tree ?? []).forEach(walk);
  return out;
}

/** Beat → 가장 많이 겹치는 L4 id. 겹치는 L4가 없으면 빠진다. → { beatId: l4Id } */
export function beatToScene(beats, scenes) {
  const map = {};
  for (const b of beats ?? []) {
    let best = null, bestOv = 0;
    for (const s of scenes) {
      if (s.clip_id !== b.clip_id) continue;
      const ov = overlap(b, s);
      if (ov > bestOv) { best = s.id; bestOv = ov; }
    }
    if (best) map[b.beat_id] = best;
  }
  return map;
}

/** 꼭 넣기로 잠근 L4 안의 Beat id (서버 locked_ids) */
export function lockedBeatIds(beats, sceneOf, nodes) {
  return (beats ?? []).filter(b => nodes?.[sceneOf[b.beat_id]]?.lock === 'must_include').map(b => b.beat_id);
}

/**
 * 계획에 든 장면(L4) 수 — S4 "장면 N개"와 편집 화면 "구간 수"가 같은 기준을 쓰게 (12-04).
 *   mode auto  : 고른 Beat 시간이 그 L4 Beat 시간의 절반 이상인 L4 (applyServerSelection과 같은 기준)
 *   mode ranges: 켠 L4 구간 수
 */
export function planSceneCount(selection, beats, tree) {
  if (selection?.mode === 'ranges') return (selection.ranges ?? []).length;
  if (selection?.mode !== 'auto') return null;
  const scenes = flatScenes(tree);
  const nodes = Object.fromEntries(scenes.map(s => [s.id, { state: 'off', lock: null }]));
  return applyServerSelection(nodes, beats, beatToScene(beats, scenes), selection.beat_ids).onIds.length;
}

/**
 * 서버가 고른 Beat → L4 켜기/끄기. 잠금은 그대로 지킨다 (꼭 넣기 = 켬, 꼭 빼기 = 끔).
 * → { nodes, onIds, excludedByLock: 서버는 골랐지만 꼭 빼기라 끈 L4 수, uncovered: Beat가 없는 L4 수 }
 */
export function applyServerSelection(nodes, beats, sceneOf, chosenIds, reasons = {}) {
  const chosen = new Set(chosenIds ?? []);
  const total = {}, picked = {}, why = {};
  for (const b of beats ?? []) {
    const sid = sceneOf[b.beat_id];
    if (!sid) continue;
    const d = b.end - b.start;
    total[sid] = (total[sid] ?? 0) + d;
    if (chosen.has(b.beat_id)) {
      picked[sid] = (picked[sid] ?? 0) + d;
      if (reasons[b.beat_id] && !why[sid]) why[sid] = reasons[b.beat_id];
    }
  }
  const next = { ...nodes };
  const onIds = [];
  let excludedByLock = 0, uncovered = 0;
  for (const [id, node] of Object.entries(nodes ?? {})) {
    if (!total[id]) uncovered++;
    const want = total[id] ? (picked[id] ?? 0) / total[id] >= ON_SHARE : false;
    if (node?.lock === 'must_include') { onIds.push(id); continue; }
    if (node?.lock === 'must_exclude') { if (want) excludedByLock++; continue; }
    next[id] = { ...(node ?? { lock: null }), state: want ? 'on' : 'off', by: 'ai', reason: want ? why[id] ?? null : null };
    if (want) onIds.push(id);
  }
  return { nodes: next, onIds, excludedByLock, uncovered };
}
