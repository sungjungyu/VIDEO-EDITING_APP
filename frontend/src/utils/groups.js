// 타임라인 색 기준: L2(행동 흐름) 순서대로 4색을 돌려 쓴다 (S4 구조 편집·가편집 화면 공통)
const TOPIC_COLORS = ['--topic-1', '--topic-2', '--topic-3', '--topic-4'];
export const colorOf = (i) => `var(${TOPIC_COLORS[i % TOPIC_COLORS.length]})`;

/** L2 묶음: L1 아래 자식들을 순서대로 이어 붙인 목록 (L1에 자식이 없으면 L1 자신) */
export function l2Groups(tree) {
  return (tree ?? []).flatMap(t => (t.children?.length ? t.children : [t]));
}

/** 장면(L4)마다 속한 L2 순번: [{ ...scene, groupIdx, group }] */
export function scenesWithGroup(tree) {
  const out = [];
  const walk = (node, gi, g) => (node.level === 'scene' ? out.push({ ...node, groupIdx: gi, group: g })
    : (node.children ?? []).forEach(c => walk(c, gi, g)));
  l2Groups(tree).forEach((g, i) => walk(g, i, g));
  return out;
}

/** 결과 계획의 keep(클립 초) → 결과 타임라인 구간 [{start, end(결과 초), color, title}]. 색은 그 구간이 속한 L2 */
export function keepSegments(keep, tree) {
  const scenes = scenesWithGroup(tree);
  return (keep ?? []).map(k => {
    const mid = (k.start + k.end) / 2;
    const sc = scenes.find(s => s.clip_id === k.clip_id && s.clip_start <= mid && mid < s.clip_end);
    return { start: k.out_start, end: k.out_start + (k.end - k.start),
             color: sc ? colorOf(sc.groupIdx) : 'var(--color-text-muted)', title: sc?.group?.title ?? k.clip_id };
  });
}
