import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import Icon from './icons.jsx';
import useFrames from './useFrames.js';

// 편집 화면 아래 전체 타임라인 (capcut_empty.png / capcut_filled.png 배치).
// 도구줄은 모양만 두고 흐리게(누르면 "연동 예정"). 동작은 재생 헤드·눈금 클릭 이동·구간 선택까지만.
// [아이콘, ▾ 있음, 켜진 색, 중심 x] — 중심 x는 capcut_empty.png에서 잰 값. 왼쪽 묶음은 패널 왼쪽에서, 오른쪽 묶음은 패널 오른쪽에서
const LEFT_TOOLS = [['plus', false, false, 24], ['sep', 0, 0, 54], ['cursor', true, false, 85], ['undo', 0, 0, 189],
  ['redo', 0, 0, 244], ['split', 0, 0, 297], ['splitL', 0, 0, 351], ['splitR', 0, 0, 405], ['trash', 0, 0, 459],
  ['marker', 0, 0, 513], ['freeze', 0, 0, 569], ['wand', 0, 0, 620]];
const RIGHT_TOOLS = [['mic', 0, 0, 645], ['sep', 0, 0, 608], ['link', false, true, 571], ['magnet', false, true, 517],
  ['chain', true, true, 456], ['preview', true, false, 377], ['sep', 0, 0, 331], ['subtitle', 0, 0, 294],
  ['zoomOut', 0, 0, 239], ['slider', 0, 0, 130], ['zoomIn', 0, 0, 24]];

const HEAD_W = 262;          // 트랙 머리 열(185) + 커버 칸: 캡처에서 클립이 x 275(패널 안 262)부터 시작
const FIT = 0.9;             // 결과 전체가 트랙 폭의 90%를 차지 (캡처: 18분 결과가 20분 눈금 안)
const THUMB_H = 63;
const THUMB_W = 112;

function Toolbar({ onPlanned }) {
  const item = (side) => ([name, chev, on, cx], i) => {
    const pos = side === 'left' ? { left: cx } : { right: cx };
    if (name === 'sep') return <span key={i} className={`cc-tsep ${side}`} style={pos} />;
    if (name === 'slider') return <span key={i} className={`cc-zoom ${side}`} style={pos}><span /></span>;
    return (
      <button key={i} className={`cc-tool ${side}${on ? ' on' : ''}${chev ? ' chev' : ''}`} style={pos}
              onClick={onPlanned} title="연동 예정">
        <Icon name={name} size={22} />{chev ? <Icon name="chevDown" size={14} /> : null}
      </button>
    );
  };
  return (
    <div className="cc-toolbar" aria-label="편집 도구 (연동 예정)">
      {LEFT_TOOLS.map(item('left'))}
      {RIGHT_TOOLS.map(item('right'))}
    </div>
  );
}

function ticks(duration, pps) {
  const step = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find(s => s * pps >= 70) ?? 900;
  const out = [];
  for (let t = 0; t <= duration / FIT + 1e-6; t += step) out.push(t);
  return { step, out };
}
const mmss = (t) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

/** 블록 하나의 썸네일 띠: 블록 폭을 112px 칸으로 나눠 각 칸 가운데 시각의 프레임 */
function thumbTimes(block, pps) {
  const n = Math.max(1, Math.ceil(((block.end - block.start) * pps) / THUMB_W));
  return Array.from({ length: n }, (_, i) => +(block.start + ((i + 0.5) / n) * (block.end - block.start)).toFixed(2));
}

export default function CcTimeline({ filled, blocks = [], lines = [], duration = 0, time = 0, src,
                                     selectedId, onSelect, onSeek, onPlanned }) {
  const areaRef = useRef(null);
  const [width, setWidth] = useState(1600);
  useLayoutEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const trackW = Math.max(200, width - HEAD_W - 16);
  const pps = duration ? (trackW * FIT) / duration : 1;
  const x = (t) => HEAD_W + t * pps;
  const allThumbs = useMemo(() => blocks.flatMap(b => thumbTimes(b, pps)), [blocks, pps]);
  const frames = useFrames(filled ? src : null, allThumbs, THUMB_H);
  const { out: tickList, step } = ticks(duration, pps);

  const seekFromEvent = (e) => {
    if (!filled || !duration) return;
    const r = areaRef.current.getBoundingClientRect();
    const t = (e.clientX - r.left - HEAD_W) / pps;
    if (t < 0) return;
    onSeek?.(Math.min(duration, t));
  };

  return (
    <section className="cc-panel cc-timeline">
      <Toolbar onPlanned={onPlanned} />
      <div className="cc-tl-area" ref={areaRef}>
        {!filled ? (
          <>
            <div className="cc-tl-headcol-empty" />
            <div className="cc-playhead empty" style={{ left: 117 }}><span className="cc-ph-handle" /></div>
            <div className="cc-dropzone">
              <Icon name="film" size={24} /><span>여기로 자료를 드래그하여 만들기 시작</span>
            </div>
          </>
        ) : (
          <>
            <div className="cc-ruler" onClick={seekFromEvent}>
              {tickList.map(t => (
                <span key={t} className="cc-tick" style={{ left: x(t) }}>{t % (step * 5) === 0 || step >= 60 ? `|${mmss(t)}` : '|'}</span>
              ))}
            </div>
            <div className="cc-tl-spacer" onClick={() => onSelect?.(null)} />

            <div className="cc-track video">
              <div className="cc-track-head">
                <Icon name="film" size={18} /><Icon name="lock" size={16} /><Icon name="eye" size={16} />
                <Icon name="speaker" size={16} /><Icon name="more" size={16} />
              </div>
              <button className="cc-cover" onClick={onPlanned} title="연동 예정"><Icon name="pencil" size={16} />커버</button>
              {blocks.map(b => (
                <div key={b.id} className={`cc-clip${b.id === selectedId ? ' sel' : ''}`} data-block={b.id}
                     style={{ left: x(b.start), width: Math.max(2, (b.end - b.start) * pps - 2), '--c': b.color }}
                     title={`${b.title} · ${mmss(b.start)}~${mmss(b.end)} · 렌더 조각 ${b.pieces.length}개`}
                     onClick={(e) => { e.stopPropagation(); onSelect?.(b.id); seekFromEvent(e); }}>
                  <div className="cc-clip-name">{b.title}</div>
                  <div className="cc-clip-thumbs">
                    {thumbTimes(b, pps).map(t => (
                      <span key={t} style={{ backgroundImage: frames[t] ? `url(${frames[t]})` : undefined }} />
                    ))}
                  </div>
                  <div className="cc-clip-band" />
                  {/* 렌더 조각(plan.keep) 하나하나: 경계는 얇은 선. 장면 안에서 잘려 나간 자리 */}
                  {b.pieces.map((p, i) => (
                    <span key={i} className="rt-seg cc-piece" style={{ left: (p.start - b.start) * pps, width: (p.end - p.start) * pps }} />
                  ))}
                  {b.cuts.map(c => <span key={c} className="cc-cut" style={{ left: (c - b.start) * pps }} />)}
                </div>
              ))}
            </div>

            <div className="cc-track text">
              <div className="cc-track-head">
                <Icon name="text" size={18} /><Icon name="lock" size={16} /><Icon name="eye" size={16} />
              </div>
              {lines.map(l => (
                <div key={l.id} className={`cc-line${l.blockId === selectedId ? ' sel' : ''}`}
                     style={{ left: x(l.start), width: Math.max(2, (l.end - l.start) * pps) }} title={l.text}
                     onClick={(e) => { e.stopPropagation(); onSelect?.(l.blockId); seekFromEvent(e); }}>
                  <span>{l.text}</span>
                </div>
              ))}
            </div>

            <div className="cc-playhead" style={{ left: x(Math.min(time, duration)) }}><span className="cc-ph-handle" /></div>
          </>
        )}
        <div className="cc-hscroll"><span /></div>
      </div>
    </section>
  );
}
