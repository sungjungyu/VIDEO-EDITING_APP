import { describe, expect, it } from 'vitest';
import { applyServerSelection, beatToScene, flatScenes, lockedBeatIds, planSceneCount } from './beatMap.js';

const sc = (id, s, e) => ({ id, level: 'scene', clip_id: 'c01', clip_start: s, clip_end: e, children: [] });
const tree = [{ id: 'p', level: 'topic', children: [{ id: 'f', level: 'task', children: [{ id: 'a', level: 'situation',
  children: [sc('s1', 0, 30), sc('s2', 30, 60), sc('s3', 60, 90)] }] }] }];
const beats = [
  { beat_id: 'b1', clip_id: 'c01', start: 1, end: 10 },
  { beat_id: 'b2', clip_id: 'c01', start: 12, end: 28 },
  { beat_id: 'b3', clip_id: 'c01', start: 27, end: 40 },   // 경계에 걸침: s2에 더 많이
  { beat_id: 'b4', clip_id: 'c01', start: 61, end: 80 },
  { beat_id: 'x', clip_id: 'c02', start: 0, end: 5 },      // 다른 클립: 붙을 L4 없음
];
const nodes = { s1: { state: 'on', lock: null }, s2: { state: 'on', lock: null }, s3: { state: 'on', lock: null } };

describe('beatToScene', () => {
  it('가장 많이 겹치는 L4에 붙이고, 겹치는 L4가 없으면 뺀다', () => {
    expect(beatToScene(beats, flatScenes(tree))).toEqual({ b1: 's1', b2: 's1', b3: 's2', b4: 's3' });
  });
});

describe('applyServerSelection', () => {
  const sceneOf = beatToScene(beats, flatScenes(tree));
  it('L4에 속한 Beat 시간의 절반 이상을 골랐으면 켜고, 아니면 끈다', () => {
    // s1: b1(9) 고름 / 전체 25 → 36% → 끔 · s2: b3 고름 → 켬 · s3: 안 고름 → 끔
    const r = applyServerSelection(nodes, beats, sceneOf, ['b1', 'b3'], { b3: 'AI 점수 0.80' });
    expect([r.nodes.s1.state, r.nodes.s2.state, r.nodes.s3.state]).toEqual(['off', 'on', 'off']);
    expect(r.nodes.s2).toMatchObject({ by: 'ai', reason: 'AI 점수 0.80' });
    expect(r.onIds).toEqual(['s2']);
  });
  it('꼭 넣기는 켜 둔 채, 꼭 빼기는 끈 채 두고 서버가 고른 꼭 빼기 수를 센다', () => {
    const locked = { ...nodes, s1: { state: 'on', lock: 'must_include' }, s3: { state: 'off', lock: 'must_exclude' } };
    const r = applyServerSelection(locked, beats, sceneOf, ['b4']);
    expect(r.nodes.s1.state).toBe('on');
    expect(r.nodes.s3.state).toBe('off');
    expect(r.excludedByLock).toBe(1);
    expect(r.onIds).toEqual(['s1']);
  });
  it('계획 장면 수: auto는 절반 이상 기준(S4와 같음), ranges는 구간 수', () => {
    expect(planSceneCount({ mode: 'auto', beat_ids: ['b1', 'b3'] }, beats, tree)).toBe(1);
    expect(planSceneCount({ mode: 'ranges', ranges: [{}, {}] }, beats, tree)).toBe(2);
    expect(planSceneCount({ mode: 'all' }, beats, tree)).toBeNull();
  });
  it('꼭 넣기 L4 안의 Beat를 locked_ids로', () => {
    expect(lockedBeatIds(beats, sceneOf, { s1: { lock: 'must_include' } })).toEqual(['b1', 'b2']);
  });
});
