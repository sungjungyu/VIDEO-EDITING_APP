// 편집 화면(캡컷식) 맨 뒤 상태에 쓰는 계산. 서버 응답(plan.keep, 트리)만으로 만들고 값을 지어내지 않는다.
//   keep: [{ clip_id, start, end (클립 초), out_start (결과 초) }]  — 렌더 조각
//   tree: 4단 트리 (L4 = level 'scene', clip_id·clip_start·clip_end, lines[{id,start,end,text}] 전체 타임라인 초)
import { colorOf, scenesWithGroup } from './groups.js';

const EPS = 0.15;   // 문장 경계 여유 (렌더 조각은 말 앞뒤에 0.08~0.12초 여유를 둔다)

/** 장면(L4)마다 위쪽 노드 [L1, L2, L3, L4] */
export function scenePaths(tree) {
  const out = {};
  const walk = (node, path) => {
    const next = [...path, node];
    if (node.level === 'scene') out[node.id] = next;
    else (node.children ?? []).forEach(c => walk(c, next));
  };
  (tree ?? []).forEach(n => walk(n, []));
  return out;
}

/** 렌더 조각이 속한 장면(L4): 조각 가운데가 장면 클립 구간 안 */
function sceneOf(scenes, k) {
  const mid = (k.start + k.end) / 2;
  return scenes.find(s => s.clip_id === k.clip_id && s.clip_start <= mid && mid < s.clip_end) ?? null;
}

/**
 * 영상 트랙 블록: 결과 순서대로 이어진 조각들을 같은 L4끼리 묶는다.
 * [{ id, start, end (결과 초), color, title, scene, path, clipId, srcStart, srcEnd (클립 초),
 *    cuts: [블록 안 조각 경계(결과 초)], pieces: [{ start, end, srcStart, srcEnd }] }]
 */
export function sceneBlocks(keep, tree) {
  const scenes = scenesWithGroup(tree);
  const paths = scenePaths(tree);
  const blocks = [];
  for (const k of keep ?? []) {
    const sc = sceneOf(scenes, k);
    const piece = { start: k.out_start, end: k.out_start + (k.end - k.start), srcStart: k.start, srcEnd: k.end };
    const last = blocks[blocks.length - 1];
    const key = sc ? sc.id : `?${k.clip_id}`;
    if (last && last.key === key && Math.abs(last.end - piece.start) < 0.05) {
      last.cuts.push(piece.start);
      last.pieces.push(piece);
      last.end = piece.end;
      last.srcEnd = Math.max(last.srcEnd, piece.srcEnd);
      continue;
    }
    blocks.push({
      key, id: `b${blocks.length + 1}`, start: piece.start, end: piece.end,
      color: sc ? colorOf(sc.groupIdx) : 'var(--color-text-muted)',
      title: sc?.title ?? k.clip_id, scene: sc, path: sc ? paths[sc.id] ?? [] : [],
      clipId: k.clip_id, srcStart: piece.srcStart, srcEnd: piece.srcEnd, cuts: [], pieces: [piece],
    });
  }
  return blocks;
}

/**
 * 대사 트랙: 분석 문장(전체 타임라인 초)을 결과 시각으로 옮긴다. 한 렌더 조각 안에 문장 전체가 들어간 것만 남기고,
 * 잘려 나간(조각에 걸치거나 빠진) 문장은 뺀다.
 * 장면의 문장: 서버 트리 모양(scene.lines) 또는 화면 트리 모양(scene.sentence_ids + sentences 목록).
 * 클립 시작 초 = 장면의 전체 초 - 클립 안 초 (화면 트리에는 클립 목록이 없다)
 * → [{ id, start, end (결과 초), text, blockId }]
 */
export function resultLines(blocks, sentences = []) {
  const byId = Object.fromEntries(sentences.map(s => [s.id, s]));
  const out = [];
  for (const b of blocks) {
    const sc = b.scene;
    const lines = sc?.lines ?? (sc?.sentence_ids ?? []).map(id => byId[id]).filter(Boolean);
    const offset = sc ? (sc.start ?? 0) - (sc.clip_start ?? 0) : 0;
    for (const line of lines) {
      const s = line.start - offset, e = (line.end ?? line.start) - offset;
      const piece = b.pieces.find(p => s >= p.srcStart - EPS && e <= p.srcEnd + EPS);
      if (!piece || !line.text?.trim()) continue;
      const start = piece.start + Math.max(0, s - piece.srcStart);
      const end = Math.min(piece.end, piece.start + (e - piece.srcStart));
      if (end > start) out.push({ id: line.id, start, end, text: line.text, blockId: b.id });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** 결과 시각 t에 있는 블록 */
export function blockAt(blocks, t) {
  return blocks.find(b => b.start <= t && t < b.end) ?? null;
}
