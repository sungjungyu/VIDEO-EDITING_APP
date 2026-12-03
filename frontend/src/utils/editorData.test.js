import { describe, expect, it } from 'vitest';
import { blockAt, resultLines, sceneBlocks, scenePaths } from './editorData.js';

const scene = (id, cs, ce, lines = []) => ({ id, level: 'scene', title: id, clip_id: 'c01', clip_start: cs, clip_end: ce,
  start: cs, end: ce, lines, children: [] });
const tree = [{
  id: 'p01', level: 'topic', title: '집', children: [{
    id: 'f01', level: 'task', title: '양치', children: [{
      id: 'a01', level: 'situation', title: '욕실', children: [
        scene('s1', 0, 30, [{ id: 't1', start: 1, end: 3, text: '안녕' }, { id: 't2', start: 5, end: 9, text: '잘린 문장' },
          { id: 't3', start: 20, end: 22, text: '남은 문장' }]),
        scene('s2', 30, 60, [{ id: 't4', start: 31, end: 33, text: '둘째' }]),
      ],
    }],
  }],
}];
// s1 안에서 두 조각(0.8~3.2, 19.9~22.1), s2 한 조각
const keep = [
  { clip_id: 'c01', start: 0.8, end: 3.2, out_start: 0 },
  { clip_id: 'c01', start: 19.9, end: 22.1, out_start: 2.4 },
  { clip_id: 'c01', start: 30.9, end: 33.1, out_start: 4.6 },
];

describe('sceneBlocks', () => {
  it('같은 L4 조각을 한 블록으로 묶고 조각 경계를 남긴다', () => {
    const b = sceneBlocks(keep, tree);
    expect(b.map(x => [x.title, x.start, +x.end.toFixed(2)])).toEqual([['s1', 0, 4.6], ['s2', 4.6, 6.8]]);
    expect(b[0].cuts).toEqual([2.4]);
    expect(b[0].pieces).toHaveLength(2);
    expect(b[0].path.map(n => n.title)).toEqual(['집', '양치', '욕실', 's1']);
  });
  it('결과에서 떨어진 같은 장면은 다른 블록', () => {
    const k = [keep[0], keep[2], { clip_id: 'c01', start: 19.9, end: 22.1, out_start: 4.6 }];
    expect(sceneBlocks(k, tree).map(x => x.title)).toEqual(['s1', 's2', 's1']);
  });
});

describe('resultLines', () => {
  it('조각 안에 다 들어간 문장만 결과 시각으로 옮기고 잘린 문장은 뺀다', () => {
    const lines = resultLines(sceneBlocks(keep, tree));
    expect(lines.map(l => [l.text, +l.start.toFixed(2), +l.end.toFixed(2)])).toEqual([
      ['안녕', 0.2, 2.2], ['남은 문장', 2.5, 4.5], ['둘째', 4.7, 6.7]]);
  });
  it('화면 트리 모양(sentence_ids + sentences)도 받고, 클립 시작 초(장면 전체 초 - 클립 안 초)를 뺀다', () => {
    const adapted = JSON.parse(JSON.stringify(tree));
    const s1 = adapted[0].children[0].children[0].children[0];
    delete s1.lines;
    Object.assign(s1, { start: 100, end: 130, sentence_ids: ['t1', 't2'] });   // 두 번째 클립: 전체 100초 = 클립 0초
    const sentences = [{ id: 't1', start: 101, end: 103, text: '안녕' }, { id: 't2', start: 105, end: 109, text: '잘린 문장' }];
    expect(resultLines(sceneBlocks(keep, adapted), sentences).map(l => l.text)).toEqual(['안녕', '둘째']);
  });
});

describe('scenePaths / blockAt', () => {
  it('경로와 위치 찾기', () => {
    expect(Object.keys(scenePaths(tree))).toEqual(['s1', 's2']);
    const b = sceneBlocks(keep, tree);
    expect(blockAt(b, 5)?.title).toBe('s2');
    expect(blockAt(b, 99)).toBeNull();
  });
});
