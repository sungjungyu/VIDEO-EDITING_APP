import { describe, expect, it } from 'vitest';
import { buildSummary } from './summary.js';

const blocks = [
  { path: [{ title: '집' }], pieces: [{ start: 0, end: 10 }, { start: 10, end: 15 }] },
  { path: [{ title: '야외' }], pieces: [{ start: 15, end: 40 }] },
  { path: [{ title: '집' }], pieces: [{ start: 40, end: 50 }] },
];

describe('buildSummary', () => {
  it('실제 값으로 길이·오차·꼭 넣기·L1 분량·시간을 만든다', () => {
    const s = buildSummary({
      render: { duration: 603, elapsed_sec: 3000 },
      plan: { selection: { mode: 'auto', target_sec: 600, beat_ids: ['b1', 'b2', 'b3'],
        reasons: { b1: 'AI 점수 0.95 · 요청상 꼭 넣기 · …', b2: 'AI 점수 0.2 · 말', b9: '요청상 꼭 넣기(안 고름)' } } },
      metrics: { source_sec: 3588, word_cuts: 0, lines_cut: 57, lines: 696 },
      treeMeta: { counts: { l1: 2, l2: 16, l3: 35, l4: 176 }, elapsed_sec: 0.3 },
      blocks, request: { one_line: ' 한 줄 ', intent: '' },
      stages: { audio: 1, transcribe_and_scenes: 2, judge: 3 },
      selectUsage: { elapsed_sec: 94.5 }, cost: { krw: 121, lines: ['a'] },
    });
    expect(s.errorPct).toBeCloseTo(0.5);
    expect(s.mustCount).toBe(1);                               // 고른 Beat 중 꼭 넣기만
    expect(s.byL1).toEqual([{ name: '집', sec: 25 }, { name: '야외', sec: 25 }]);
    expect(s.oneLine).toBe('한 줄');
    expect(s.intent).toBeNull();
    expect(s.times).toEqual([['분석', 6], ['목차 정리', 0.3], ['AI 장면 선택', 94.5], ['렌더', 3000]]);
  });
  it('이번 실행이 캐시로만 돌았으면 cacheOnly, 첫 분석 기록은 그대로 넘긴다', () => {
    const first = { sec: 484.6, krw: 601, source: '12-03 측정 기록', scope: '분석 + 목차' };
    const s = buildSummary({ render: { duration: 300 }, aiCalls: { requests: 0, cacheHits: 6 }, firstRun: first });
    expect(s.cacheOnly).toBe(true);
    expect(s.firstRun).toBe(first);
    expect(buildSummary({ aiCalls: { requests: 1, cacheHits: 5 } }).cacheOnly).toBe(false);
    expect(buildSummary({}).cacheOnly).toBe(false);
  });
  it('기록이 없으면 null (지어내지 않는다)', () => {
    const s = buildSummary({ render: { duration: 300 }, plan: { selection: { mode: 'ranges', target_sec: 300 } } });
    expect(s.mustCount).toBeNull();                            // AI 장면 선택을 쓰지 않음
    expect([s.sourceSec, s.wordCuts, s.costKrw, s.counts]).toEqual([null, null, null, null]);
    expect(s.times.map(t => t[1])).toEqual([null, null, null, null]);
  });
});
