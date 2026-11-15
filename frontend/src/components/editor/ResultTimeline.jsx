import { useRef, useState } from 'react';
import { fmtDuration } from '../../utils/format.js';

// 가편집 화면 타임라인: 눈금 + 영상 트랙(결과에 남은 구간, 결과 순서·길이대로) + 재생 위치 선.
// segments: [{ start, end (결과 영상 초), color, title }] · duration: 결과 길이 · time: 재생 위치 · onSeek(초)
const ZOOMS = [1, 2, 4, 8];

function ticks(duration, zoom) {
  if (!duration) return [];
  const raw = duration / (8 * zoom);
  const step = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find(s => s >= raw) ?? 900;
  const out = [];
  for (let t = 0; t <= duration + 1e-6; t += step) out.push(t);
  return out;
}

export default function ResultTimeline({ segments = [], duration = 0, time = null, onSeek, emptyText }) {
  const [zoom, setZoom] = useState(1);
  const bodyRef = useRef(null);
  const empty = !duration || segments.length === 0;
  const pct = (t) => `${(t / duration) * 100}%`;

  const seekAt = (e) => {
    if (empty || !onSeek) return;
    const r = bodyRef.current.getBoundingClientRect();
    onSeek(Math.max(0, Math.min(duration, ((e.clientX - r.left) / r.width) * duration)));
  };

  return (
    <div className="rt">
      <div className="rt-toolbar">
        <span className="sec" style={{ margin: 0 }}>타임라인</span>
        <span className="lb">{empty ? '' : `결과 ${fmtDuration(duration)} · 구간 ${segments.length}개`}</span>
        <span className="row" style={{ marginLeft: 'auto', gap: 4 }}>
          <button className="btn-icon" aria-label="축소" disabled={empty || zoom === ZOOMS[0]}
                  onClick={() => setZoom(ZOOMS[Math.max(0, ZOOMS.indexOf(zoom) - 1)])}>−</button>
          <button className="btn-icon" aria-label="확대" disabled={empty || zoom === ZOOMS[ZOOMS.length - 1]}
                  onClick={() => setZoom(ZOOMS[Math.min(ZOOMS.length - 1, ZOOMS.indexOf(zoom) + 1)])}>＋</button>
          <button style={{ height: 28, fontSize: 12 }} disabled={empty || zoom === 1} onClick={() => setZoom(1)}>전체 보기</button>
        </span>
      </div>
      <div className="rt-scroll">
        <div className="rt-content" style={{ width: `${zoom * 100}%` }}>
          <div className="rt-row">
            <span className="rt-label">시간</span>
            <div className="rt-ruler">
              {ticks(duration, zoom).map(t => (
                <span key={t} className="rt-tick" style={{ left: pct(t) }}>{fmtDuration(t)}</span>
              ))}
            </div>
          </div>
          <div className="rt-row">
            <span className="rt-label">영상</span>
            <div className="rt-track" ref={bodyRef} onClick={seekAt} data-empty={empty || undefined}>
              {empty
                ? <span className="lb rt-empty">{emptyText ?? '결과가 생기면 남긴 구간이 여기에 순서대로 놓여요'}</span>
                : segments.map((s, i) => (
                  <div key={i} className="rt-seg" title={`${s.title ?? ''} ${fmtDuration(s.start)}~${fmtDuration(s.end)}`}
                       style={{ left: pct(s.start), width: pct(s.end - s.start), background: s.color }} />
                ))}
              {!empty && time != null && <div className="rt-playhead" style={{ left: pct(Math.min(time, duration)) }} />}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
