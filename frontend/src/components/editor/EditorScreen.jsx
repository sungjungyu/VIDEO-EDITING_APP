import { Fragment, useEffect, useRef, useState } from 'react';
import { useProject } from '../../state/ProjectContext.jsx';
import { USE_MOCK } from '../../api/index.js';
import { fmtDuration } from '../../utils/format.js';
import ResultTimeline from './ResultTimeline.jsx';

// 가편집 화면 (11-15 미팅): 빈 화면에서 시작 → [영상 가져오기] → ①~③ → 렌더 → 결과가 여기로 돌아온다.
// 배치는 A안 web/ 편집 화면(플레이어 + 타임라인)을 참고해 새로 그림. 수동 편집은 만들지 않는다(흐린 버튼 + 연동 예정).
const PLANNED = ['문장 목록', 'AI에게 요청', '자막 모양'];

function Player({ src, onTime, seekTo, emptyChildren }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current && seekTo != null) ref.current.currentTime = seekTo.t;
  }, [seekTo]);
  if (!src) return <div className="editor-player-empty">{emptyChildren}</div>;
  return (
    <video ref={ref} src={src} controls playsInline preload="metadata"
           onTimeUpdate={(e) => onTime?.(e.currentTarget.currentTime)}
           className="editor-video" />
  );
}

export default function EditorScreen({ result = null }) {
  // result: { src, duration, segments, info } — 4번(렌더 연결)에서 채운다. 지금은 비어 있다
  const { status, clips, navigate, transition, renderError, notice, setNotice } = useProject();
  const [time, setTime] = useState(null);
  const [seekTo, setSeekTo] = useState(null);
  const totalSec = clips.reduce((s, c) => s + (c.duration ?? 0), 0);

  // mock: 렌더 진행 화면이 없어졌으므로 바로 끝난 것으로 둔다 (새 틀에서 열리기만)
  useEffect(() => {
    if (!USE_MOCK || status !== 'rendering') return;
    const id = setTimeout(() => transition('RENDER_SUCCESS'), 800);
    return () => clearTimeout(id);
  }, [status]);

  let empty;
  if (status === 'created' || clips.length === 0) {
    empty = (
      <>
        <div className="editor-empty-title">편집할 영상을 가져와 시작하세요</div>
        <div className="lb">영상을 올리면 AI가 분석해 목차를 만들고, 고른 장면으로 가편집 영상을 만들어 여기에 보여 드려요</div>
        <button className="btn-primary" onClick={() => navigate('s1')}>영상 가져오기</button>
      </>
    );
  } else if (status === 'rendering') {
    empty = <div className="editor-empty-title">가편집 영상을 만드는 중…</div>;
  } else if (status === 'render_failed') {
    empty = (
      <>
        <div className="editor-empty-title" style={{ color: 'var(--color-danger)' }}>렌더에 실패했어요</div>
        <div className="lb">{renderError?.message ?? ''}</div>
        <button onClick={() => transition('BACK_TO_EDITOR')}>구조 편집으로</button>
      </>
    );
  } else if (status === 'rendered' && USE_MOCK) {
    empty = <div className="editor-empty-title">mock 모드: 결과 영상 없음</div>;
  } else {
    const next = status === 'clips_ready' ? ['s2', '요청 쓰기'] : ['s4', '구조 편집으로'];
    empty = (
      <>
        <div className="editor-empty-title">아직 가편집 결과가 없어요</div>
        <div className="lb">구조 편집에서 장면을 고르고 [렌더]를 누르면 결과가 여기에 채워져요</div>
        <button className="btn-primary" onClick={() => navigate(next[0])}>{next[1]}</button>
      </>
    );
  }

  return (
    <div className="app-shell fill editor">
      <div className="editor-main">
        <div className="editor-player">
          <Player src={result?.src} onTime={setTime} seekTo={seekTo} emptyChildren={empty} />
        </div>
        <ResultTimeline segments={result?.segments ?? []} duration={result?.duration ?? 0} time={time}
                        onSeek={(t) => setSeekTo({ t })} />
      </div>

      <aside className="editor-side">
        {notice && (
          <div className="warn">
            <div>{notice}</div>
            <button style={{ marginTop: 8, height: 28, fontSize: 12 }} onClick={() => setNotice(null)}>닫기</button>
          </div>
        )}
        <div className="card">
          <div className="sec" style={{ marginBottom: 8 }}>영상 정보</div>
          <dl className="editor-info">
            <dt>원본</dt><dd>{clips.length ? `클립 ${clips.length}개 · ${fmtDuration(totalSec)}` : '–'}</dd>
            <dt>결과</dt><dd>{result ? fmtDuration(result.duration) : '–'}</dd>
            {result?.info?.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}
          </dl>
        </div>

        <div className="card">
          <div className="sec" style={{ marginBottom: 8 }}>편집 <span className="lb">연동 예정</span></div>
          <div className="editor-planned">
            {PLANNED.map(name => (
              <button key={name} disabled title="연동 예정">{name}</button>
            ))}
          </div>
        </div>

        <div className="editor-side-bottom">
          {clips.length > 0 && status !== 'created' && (
            <button onClick={() => navigate(status === 'clips_ready' ? 's2' : 's4')} disabled={status === 'rendering'}>
              {status === 'clips_ready' ? '요청 쓰기' : '구조 편집으로'}
            </button>
          )}
          <button className="btn-primary" disabled title="연동 예정">내보내기 · 연동 예정</button>
        </div>
      </aside>
    </div>
  );
}
