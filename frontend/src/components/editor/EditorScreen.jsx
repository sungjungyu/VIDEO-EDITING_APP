import { useEffect, useMemo, useRef, useState } from 'react';
import { useProject } from '../../state/ProjectContext.jsx';
import { USE_MOCK, clipProxyUrl, ensureProject, getAnalysis, getJob, getMetrics, getRenderResult, getSelectUsage, getTree,
  sumSelectRuns,
  startRender }
  from '../../api/index.js';
import { fmtAspect, fmtDuration } from '../../utils/format.js';
import { combinedCost, fmtKrw } from '../../utils/cost.js';
import { resultLines, sceneBlocks } from '../../utils/editorData.js';
import { planSceneCount } from '../../utils/beatMap.js';
import { buildSummary } from '../../utils/summary.js';
import { firstRunRecord } from '../../utils/firstRun.js';
import SummaryCard from './SummaryCard.jsx';
import Icon from './icons.jsx';
import CcTimeline from './CcTimeline.jsx';
import useFrames from './useFrames.js';
import './editor.css';

// 편집 화면 (12-03, 캡컷 PC 편집 화면 캡처 배치: capcut_empty.png / capcut_filled.png).
// 맨 앞 빈 상태: [가져오기] → ① 영상 올리기 화면으로 넘어가 거기서 올린다 (12-04: 편집 화면에서는 올리지 않음).
// 맨 뒤 가편집 적용 상태: 렌더 결과를 L4 장면 블록·대사 트랙으로 깔고 재생. 편집 도구는 모양만(연동 예정).
const POLL_MS = 1500;
const FPS = 30;

const tc = (sec) => {   // 00:00:00:00 (시:분:초:프레임)
  const s = Math.max(0, sec || 0);
  const f = Math.floor((s % 1) * FPS);
  const p = (n) => String(Math.floor(n)).padStart(2, '0');
  return `${p(s / 3600)}:${p((s % 3600) / 60)}:${p(s % 60)}:${p(f)}`;
};
const shotLabel = (iso) => {
  if (!iso) return '촬영 시각 없음';
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** 렌더 중이면 작업을 폴링하고, 끝나면 결과(영상·계획·트리·비용)를 읽는다 (예전 가편집 화면과 같은 동작) */
function useRenderResult(status, renderJobId, analyzeJobId, transition) {
  const [job, setJob] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (USE_MOCK || status !== 'rendering' || !renderJobId) return;
    let stopped = false, timer;
    const tick = async () => {
      try {
        const j = await getJob(renderJobId);
        if (stopped) return;
        setJob(j);
        if (j.status === 'done') { transition('RENDER_SUCCESS'); return; }
        if (j.status === 'failed' || j.status === 'canceled') {
          transition('RENDER_FAIL', { message: j.error || '렌더가 멈췄어요.' });
          return;
        }
      } catch (e) {
        if (stopped) return;
        setError(e.status === 404 ? '렌더 작업을 찾을 수 없어요. 서버가 다시 시작됐을 수 있어요.' : `서버 연결 확인 중… (${e.message})`);
      }
      timer = setTimeout(tick, POLL_MS);
    };
    tick();
    return () => { stopped = true; clearTimeout(timer); };
  }, [status, renderJobId]);

  useEffect(() => {
    if (USE_MOCK || status !== 'rendered') { setResult(null); return; }
    let stopped = false;
    Promise.all([
      getRenderResult(),
      getTree().catch(() => ({ tree: [], clips: [] })),
      analyzeJobId ? getJob(analyzeJobId).catch(() => null) : null,
    ]).then(async ([r, tree, aJob]) => {
      if (stopped || !r.render) return;
      const blocks = sceneBlocks(r.plan?.keep, tree.tree);
      const usage = aJob?.metrics?.ai_usage;
      // 장면 수: S4와 같은 기준 (AI 계획이면 Beat 시간의 절반 이상을 고른 L4, 켠 장면 계획이면 켠 L4 수)
      const sel = r.plan?.selection;
      const [beats, metrics] = await Promise.all([
        sel?.mode === 'auto' ? getAnalysis().then(a => a?.beats ?? []).catch(() => []) : [],
        getMetrics().catch(() => null),
      ]);
      if (stopped) return;
      // AI 장면 선택 기록: 서버 프로젝트(select_runs, 어느 브라우저에서나) → 없으면 이 브라우저 기록
      const selectUsage = sumSelectRuns(r.project) ?? getSelectUsage();
      // 분석 비용 = 분석 작업 + 목차 정리 + 구조 편집에서 누른 AI 장면 선택(장면 점수)
      const treeUsage = tree.meta?.ai_usage ?? null;
      const cost = usage ? combinedCost([['분석', usage], ['목차 정리', treeUsage],
        ...(selectUsage ? [['AI 장면 선택', selectUsage]] : [])]) : null;
      const parts = [usage, treeUsage, selectUsage].filter(Boolean);
      const aiCalls = parts.length ? { requests: parts.reduce((s, u) => s + (u.requests ?? 0), 0),
                                       cacheHits: parts.reduce((s, u) => s + (u.cache_hits ?? 0), 0) } : null;
      let request = null;
      try { request = JSON.parse(localStorage.getItem('vibecut_project') ?? '{}').request ?? null; } catch { /* 없음 */ }
      setResult({
        src: r.src, render: r.render, plan: r.plan, blocks, lines: resultLines(blocks, tree.sentences ?? []),
        sceneCount: planSceneCount(sel, beats, tree.tree) ?? blocks.length,
        cost,
        summary: buildSummary({ render: r.render, plan: r.plan, metrics, treeMeta: tree.meta, blocks, request,
                                stages: aJob?.metrics?.stages ?? null, selectUsage, cost, aiCalls,
                                firstRun: firstRunRecord(r.project?.clips) }),
      });
    }).catch(e => !stopped && setError(`결과를 불러오지 못했어요. (${e.message})`));
    return () => { stopped = true; };
  }, [status]);

  return { job, result, error };
}

function ClipThumb({ clip, filled }) {
  const times = useMemo(() => (filled
    ? [0.1, 0.3, 0.5, 0.7, 0.9].map(f => +(clip.duration * f).toFixed(2))
    : [+(clip.duration * 0.1).toFixed(2)]), [clip.duration, filled]);
  const frames = useFrames(USE_MOCK ? null : clipProxyUrl(clip.id), times, 70);
  return (
    <div className={filled ? 'cc-strip' : 'cc-tile-img'}>
      {times.map(t => <span key={t} style={{ backgroundImage: frames[t] ? `url(${frames[t]})` : undefined }} />)}
      {!filled && <em>{fmtDuration(clip.duration)}</em>}
    </div>
  );
}

function ResultThumb({ src, duration }) {
  const times = useMemo(() => [0.1, 0.3, 0.5, 0.7, 0.9].map(f => +(duration * f).toFixed(2)), [duration]);
  const frames = useFrames(src, times, 70);
  return <div className="cc-strip">{times.map(t => <span key={t} style={{ backgroundImage: frames[t] ? `url(${frames[t]})` : undefined }} />)}</div>;
}

export default function EditorScreen() {
  const { status, clips, navigate, transition, renderError, notice, setNotice, renderJobId, analyzeJobId } = useProject();
  const { job, result, error: loadError } = useRenderResult(status, renderJobId, analyzeJobId, transition);
  const filled = status === 'rendered' && !!result;
  const [projectName, setProjectName] = useState('VIBE CUT 프로젝트');
  const [toast, setToast] = useState(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selectedId, setSelectedId] = useState(null);
  // 가편집 요약 카드: 렌더 결과마다 처음 깔릴 때 한 번 띄운다 ("편집 화면으로 넘어가기"로 닫음, 세부 정보에서 다시 열기)
  const [summaryOpen, setSummaryOpen] = useState(false);
  const videoRef = useRef(null);
  const toastTimer = useRef(null);
  const totalSec = clips.reduce((s, c) => s + (c.duration ?? 0), 0);
  const summaryKey = result?.render?.render_id ? `vibecut_summary_seen_${result.render.render_id}` : null;
  useEffect(() => {
    if (!summaryKey) return;
    let seen = false;
    try { seen = localStorage.getItem(summaryKey) === '1'; } catch { /* 저장소 없음 */ }
    if (!seen) setSummaryOpen(true);
  }, [summaryKey]);
  const closeSummary = () => {
    setSummaryOpen(false);
    try { if (summaryKey) localStorage.setItem(summaryKey, '1'); } catch { /* 저장 못 해도 닫힘 */ }
  };

  useEffect(() => { if (!USE_MOCK) ensureProject().then(p => p?.name && setProjectName(p.name)).catch(() => {}); }, []);
  // mock: 렌더 진행이 없으므로 바로 끝난 것으로 둔다
  useEffect(() => {
    if (!USE_MOCK || status !== 'rendering') return;
    const id = setTimeout(() => transition('RENDER_SUCCESS'), 800);
    return () => clearTimeout(id);
  }, [status]);
  // 재생 중에는 매 프레임 재생 헤드를 옮긴다 (timeupdate는 1초에 4번뿐이라 헤드가 끊겨 보임)
  useEffect(() => {
    if (!playing) return;
    let id;
    const loop = () => { if (videoRef.current) setTime(videoRef.current.currentTime); id = requestAnimationFrame(loop); };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, [playing]);

  const planned = (msg = '연동 예정이에요') => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 1800);
  };

  // 가져오기·AI 가편집 시작: 올리기는 ① 영상 올리기 화면이 한다 (분석 결과가 있으면 거기서 초기화 확인도 받는다)
  const openImport = () => navigate('s1');
  // 렌더 실패 → 다시 시도: 서버에 남아 있는 같은 계획으로 다시 렌더
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState(null);
  const retryRender = async () => {
    setRetrying(true);
    setRetryError(null);
    try {
      const job = await startRender('preview');
      transition('START_RENDER', { jobId: job.job_id });
    } catch (e) {
      setRetryError(`렌더를 다시 시작하지 못했어요. (${e.message})`);
    } finally {
      setRetrying(false);
    }
  };
  const handleReset = () => {
    if (status === 'created' && clips.length === 0) return;
    if (window.confirm('처음부터 다시 시작할까요? 현재 작업이 모두 지워집니다.')) transition('RESET');
  };

  const seek = (t) => { if (videoRef.current) videoRef.current.currentTime = t; setTime(t); };
  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) v.play().catch(() => {}); else v.pause();
  };
  const selected = result?.blocks.find(b => b.id === selectedId) ?? null;
  const backTarget = status === 'clips_ready' ? ['s2', '요청 쓰기로'] : ['s4', '구조 편집으로 돌아가기'];
  const canGoBack = ['analyzed', 'rendered', 'render_failed', 'clips_ready'].includes(status);

  // ── 플레이어 영역 ──
  let playerBody;
  if (filled) {
    playerBody = (
      <video ref={videoRef} src={result.src} className="cc-video" playsInline preload="auto"
             onClick={togglePlay} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
             onTimeUpdate={(e) => !playing && setTime(e.currentTarget.currentTime)} />
    );
  } else if (status === 'rendering') {
    const pct = Math.floor(job?.progress ?? 0);
    playerBody = (
      <div className="cc-player-msg">
        <div className="cc-msg-title">가편집 영상을 만드는 중…</div>
        <div className="cc-progress"><span style={{ width: `${pct}%` }} /></div>
        <div className="cc-msg-sub">{loadError ?? job?.message ?? '렌더 작업을 기다리는 중'} · {pct}%</div>
      </div>
    );
  } else if (status === 'render_failed') {
    // ffmpeg 원문 대신 할 일을 알려 준다 (12-04: 1시간 렌더가 메모리 부족으로 한 번 실패, 다시 하면 성공). 원문은 콘솔에만
    if (renderError?.message) console.warn('[렌더 실패]', renderError.message);
    playerBody = (
      <div className="cc-player-msg">
        <div className="cc-msg-title danger">렌더에 실패했어요</div>
        <div className="cc-msg-sub">메모리 부족 등으로 렌더가 실패했어요. 다른 프로그램을 닫고 다시 시도해 주세요</div>
        <div className="cc-msg-actions">
          <button className="cc-btn primary" onClick={retryRender} disabled={retrying}>{retrying ? '다시 시작하는 중…' : '다시 시도'}</button>
          <button className="cc-btn" onClick={() => transition('BACK_TO_EDITOR')}>구조 편집으로</button>
        </div>
        {retryError && <div className="cc-msg-sub danger">{retryError}</div>}
      </div>
    );
  } else if (status === 'rendered') {
    playerBody = <div className="cc-player-msg"><div className="cc-msg-sub">{loadError ?? (USE_MOCK ? 'mock 모드: 결과 영상 없음' : '결과를 불러오는 중…')}</div></div>;
  } else if (status === 'analyzed' || status === 'clips_ready') {
    playerBody = (
      <div className="cc-player-msg">
        <div className="cc-msg-sub">아직 AI 가편집 결과가 없어요. 구조 편집에서 장면을 고르고 [렌더]를 누르면 여기로 넘어와요</div>
      </div>
    );
  }

  // ── 세부 정보 ──
  const aspect = clips[0]?.width ? fmtAspect(clips[0].width, clips[0].height) : null;
  let details;
  if (selected) {
    const path = selected.path.map(n => n.title);
    const mine = result.lines.filter(l => l.blockId === selected.id);
    const clipName = clips.find(c => c.id === selected.clipId)?.file ?? selected.clipId;
    details = [
      ['원본 클립', clipName],
      ['원본 시간', `${fmtDuration(selected.srcStart)} ~ ${fmtDuration(selected.srcEnd)}`],
      ['결과 위치', `${fmtDuration(selected.start)} ~ ${fmtDuration(selected.end)} · 렌더 조각 ${selected.pieces.length}개`],
      ['목차 위치', path.length ? path.join(' › ') : '–'],
      ['대사', mine.length ? <ul className="cc-lines">{mine.map(l => <li key={l.id}>{l.text}</li>)}</ul> : '(남은 대사 없음)'],
    ];
  } else if (filled) {
    details = [
      ['이름', projectName],
      ['원본 → 결과', `${fmtDuration(totalSec)} → ${fmtDuration(result.render.duration)}`],
      ['구간 수', `장면 ${result.sceneCount}개 · 렌더 조각 ${result.plan?.keep?.length ?? 0}개`],
      ['렌더 시간', `${Math.round(result.render.elapsed_sec)}초 · 미리보기 ${result.render.width}×${result.render.height}`],
      ['분석 비용', result.cost ? <span title={result.cost.lines.join('\n')}>{fmtKrw(result.cost.krw)}</span> : '–'],
    ];
  } else {
    details = [
      ['이름', projectName],
      ['클립 수', `${clips.length}개`],
      ['총 길이', fmtDuration(totalSec)],
      ['가로 세로 비율', aspect ? `자동 (${aspect})` : '자동'],
    ];
  }

  const duration = result?.render?.duration ?? 0;

  return (
    <div className={`cc editor${filled ? ' filled' : ''}`}>
      {/* 상단 바 */}
      <header className="cc-top">
        <button className="cc-brand" onClick={handleReset} title="처음으로 (작업 지우기)">
          <span className="logo">V</span>VIBE CUT
        </button>
        <div className="cc-title">{projectName}</div>
        <div className="cc-top-right">
          {canGoBack && (
            <button className="cc-topbtn" onClick={() => navigate(backTarget[0])}>
              <Icon name="back" size={16} />{backTarget[1]}
            </button>
          )}
          <button className="cc-export" onClick={() => planned('최종 화질 내보내기는 연동 예정이에요')}>
            <Icon name="export" size={18} />내보내기
          </button>
        </div>
      </header>

      {notice && (
        <div className="cc-notice">{notice}<button onClick={() => setNotice(null)}>닫기</button></div>
      )}

      {/* 위쪽: 자료 / 플레이어 / 세부 정보 */}
      <div className="cc-row">
        <section className="cc-panel cc-media">
          <div className="cc-tabs">
            <button className="cc-tab on"><Icon name="media" size={22} />미디어</button>
            <button className="cc-tab dim" onClick={() => planned('캡션은 연동 예정이에요')}><Icon name="caption" size={22} />캡션</button>
          </div>
          <div className="cc-media-body">
            <nav className="cc-sub">
              <div className="cc-sub-item group">가져오기<Icon name="chevUp" size={14} /></div>
              <div className="cc-sub-item on">미디어</div>
            </nav>
            <div className="cc-media-content">
              {filled ? (
                <>
                  <div className="cc-media-tools">
                    <button className="cc-smallimport" onClick={openImport}><Icon name="plusCircle" size={18} />가져오기</button>
                  </div>
                  <div className="cc-all">모두</div>
                  <div className="cc-list">
                    <div className="cc-item">
                      <ResultThumb src={result.src} duration={duration} />
                      <span className="cc-badge">AI</span>
                      <div className="cc-item-name">AI 가편집본 · {fmtDuration(duration)}</div>
                    </div>
                    {clips.map(c => (
                      <div key={c.id} className="cc-item">
                        <ClipThumb clip={c} filled />
                        <div className="cc-item-name">{c.file} · {fmtDuration(c.duration)}</div>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <button className={`cc-importbox${clips.length ? ' compact' : ''}`} onClick={openImport}>
                    <div className="cc-import-title"><Icon name="plusCircle" size={24} />가져오기</div>
                    <div className="cc-import-hint">누르면 ① 영상 올리기 화면으로 넘어가요<br />거기서 파일을 고르거나 끌어다 놓으세요</div>
                  </button>
                  {clips.length > 0 && (
                    <div className="cc-grid">
                      {clips.map(c => (
                        <div key={c.id} className="cc-tile" title={c.file}>
                          <ClipThumb clip={c} />
                          <div className="cc-tile-name">{c.file}</div>
                          <div className="cc-tile-meta">{shotLabel(c.shot_at)}</div>
                        </div>
                      ))}
                    </div>
                  )}
                  <button className="cc-aistart" onClick={openImport}>
                    <Icon name="sparkle" size={26} />
                    <span>AI 가편집 시작</span>
                    <small>{clips.length ? `클립 ${clips.length}개로 ① 영상 올리기부터 시작해요` : '① 영상 올리기부터 시작해요'}</small>
                  </button>
                </>
              )}
            </div>
          </div>
        </section>

        <section className="cc-panel cc-player">
          <div className="cc-head">플레이어</div>
          <div className="cc-player-body">
            <div className="cc-screen">{playerBody}</div>
            <div className={`cc-controls${filled ? '' : ' dim'}`}>
              <span className="cc-tc"><b>{tc(filled ? time : 0)}</b> / {tc(duration)}</span>
              <button className="cc-play" onClick={togglePlay} disabled={!filled} aria-label={playing ? '일시정지' : '재생'}>
                <Icon name={playing ? 'pause' : 'play'} size={22} />
              </button>
              <span className="cc-ctl-right">
                <button onClick={() => planned()} title="연동 예정"><Icon name="subtitle" size={20} /></button>
                <button onClick={() => planned()} title="연동 예정"><Icon name="scan" size={20} /></button>
                <button className="cc-ratio" onClick={() => planned()} title="연동 예정">가로 세로 비율</button>
                <button onClick={() => (filled ? videoRef.current?.requestFullscreen?.() : planned())} title="전체 화면"><Icon name="full" size={20} /></button>
              </span>
            </div>
          </div>
        </section>

        <section className="cc-panel cc-detail">
          <div className="cc-head accent">세부 정보</div>
          <dl className="cc-kv">
            {details.map(([k, v]) => (<div key={k} className="cc-kv-row"><dt>{k}:</dt><dd>{v}</dd></div>))}
          </dl>
          {selected && <button className="cc-clear" onClick={() => setSelectedId(null)}>선택 해제</button>}
          {filled && !selected && result?.summary && (
            <button className="cc-clear" onClick={() => setSummaryOpen(true)}>가편집 요약 보기</button>
          )}
        </section>
      </div>

      <CcTimeline filled={filled} blocks={result?.blocks ?? []} lines={result?.lines ?? []} duration={duration}
                  time={time} src={result?.src} selectedId={selectedId} onSelect={setSelectedId} onSeek={seek}
                  onPlanned={() => planned()} />

      {toast && <div className="cc-toast">{toast}</div>}
      {filled && summaryOpen && result?.summary && <SummaryCard s={result.summary} onClose={closeSummary} />}
    </div>
  );
}
