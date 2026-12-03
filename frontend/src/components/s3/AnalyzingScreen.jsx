import { useEffect, useState, useRef } from 'react';
import { useProject } from '../../state/ProjectContext.jsx';
import { getProgress, getSelection, getTree, startAnalysis, getJob, getAnalysis, getSelectUsage, USE_MOCK } from '../../api/index.js';
import { geminiCost, fmtKrw, combinedCost } from '../../utils/cost.js';
import { fmtMinSec, fmtDuration } from '../../utils/format.js';
import BottomBar from '../common/BottomBar.jsx';
import ProgressBar from '../common/ProgressBar.jsx';
import Chip from '../common/Chip.jsx';
import ClipProgressTable from './ClipProgressTable.jsx';
import AnalysisLogList from './AnalysisLogList.jsx';

// ── mock: 애니메이션으로 진행을 흉내 낸다 ──
const MOCK_STEPS = ['1. 받아쓰기', '2. 영상 분석', '3. 말·장면 맞추기', '4. 4단 구조화'];
const MOCK_THRESHOLDS = [30, 80, 95, 100];

function mockStepIndex(percent) {
  if (percent < 30) return 0;   // 받아쓰기·영상 분석은 동시에 돈다
  if (percent < 80) return 1;
  if (percent < 95) return 2;
  return 3;
}

// ── 실제: 서버 분석 작업의 stage(진행 문구) 순서. src/vibecut/services/analysis.py 와 맞춘다 ──
const REAL_STEPS = [
  { stage: '오디오 추출',        label: '1. 오디오 추출' },
  { stage: '받아쓰기·영상 분석', label: '2. 받아쓰기·영상 분석' },
  { stage: '컷 판단',            label: '3. 컷 판단' },
  { stage: '장면 나누기',        label: '4. 장면 나누기' },
  { stage: '편집 계획',          label: '5. 편집 계획' },
  { stage: '목차 정리',          label: '6. 목차 정리' },   // 분석 작업이 끝난 뒤 화면이 부르는 AI 트리 (GET /tree?ai=true)
];
const TREE_STEP = REAL_STEPS.length - 1;
const REAL_START = [0, 8, 76, 91, 96];   // 각 단계가 시작하는 진행률 (stage 문구가 없을 때 대신 쓴다)
const POLL_MS = 2000;

function realStepIndex(job) {
  const byStage = REAL_STEPS.findIndex(s => s.stage === job?.stage);
  if (byStage >= 0) return byStage;
  const p = job?.progress ?? 0;
  let idx = 0;
  REAL_START.forEach((start, i) => { if (p >= start) idx = i; });
  return idx;
}

function useMockProgress(status, transition) {
  const [percent,  setPercent]  = useState(0);
  const [elapsed,  setElapsed]  = useState(0);
  const [mockData, setMockData] = useState(null);
  const startTime     = useRef(Date.now());
  const didTransition = useRef(false);

  useEffect(() => { getProgress('analyzing').then(setMockData); }, []);

  useEffect(() => {
    if (status !== 'analyzing' || percent >= 100) return;
    const id = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startTime.current) / 1000));
      setPercent(p => Math.min(p + 1, 100));
    }, 150);
    return () => clearInterval(id);
  }, [percent, status]);

  useEffect(() => {
    if (status !== 'analyzing' || percent < 100 || didTransition.current) return;
    didTransition.current = true;
    getSelection().then(sel => transition('ANALYZE_SUCCESS', { selection: sel }));
  }, [percent, status, transition]);

  const displayPercent = status === 'analyzed' ? 100 : percent;
  const cur = mockStepIndex(displayPercent);
  return {
    percent: displayPercent,
    elapsed,
    steps: MOCK_STEPS.map((label, i) => ({
      label: i === 1 && i === cur && mockData?.clips
        ? `${label} · 클립 ${mockData.clips.filter(c => c.vision === 'done').length + 1}/${mockData.clips.length}`
        : label,
      state: displayPercent >= MOCK_THRESHOLDS[i] ? 'done' : i === cur ? 'running' : 'waiting',
    })),
    message: mockData?.current?.label ? `분석 중인 클립: ${mockData.current.label}` : '',
    remaining: `예상 남은 시간 약 ${fmtMinSec(Math.round((100 - displayPercent) * 0.15))}`,
    mockData,
  };
}

function useJobProgress(status, transition, jobId, setJobId) {
  const [job,   setJob]   = useState(null);
  const [now,   setNow]   = useState(Date.now());
  const [error, setError] = useState(null);   // 폴링 자체의 오류 (서버 연결 끊김 등)
  const [analysis, setAnalysis] = useState(null);   // 끝난 뒤 하단 숫자용 서버 분석 결과
  const [treeState, setTreeState]   = useState(status === 'analyzed' ? 'done' : 'waiting');   // 목차 정리 (AI 트리)
  const [treeNotice, setTreeNotice] = useState(null);
  const [treeUsage, setTreeUsage]   = useState(undefined);   // 목차 정리 AI 사용량 (트리 meta.ai_usage). undefined = 아직 안 읽음

  // 새로고침 등으로 목차 정리를 이 화면에서 하지 않았으면, 저장된 트리의 사용량을 읽어 비용에 넣는다
  useEffect(() => {
    if (job?.status !== 'done' || treeState !== 'done' || treeUsage !== undefined) return;
    getTree().then(t => setTreeUsage(t.meta?.ai_usage ?? null)).catch(() => setTreeUsage(null));
  }, [job?.status, treeState, treeUsage]);
  const starting = useRef(false);

  // 분석이 끝나면 서버 분석 결과를 한 번 읽어 하단 숫자(길이·장면·문장·화자)를 채운다
  useEffect(() => {
    if (job?.status !== 'done' || analysis) return;
    getAnalysis().then(setAnalysis).catch(() => {});
  }, [job?.status]);

  // 분석 시작: 작업 id가 없을 때 한 번 (다시 시도 시 RETRY_ANALYZE가 id를 비운다)
  useEffect(() => {
    if (status !== 'analyzing' || jobId || starting.current) return;
    starting.current = true;
    startAnalysis({})
      .then(j => { setJob(j); setJobId(j.job_id); })
      .catch(e => transition('ANALYZE_FAIL', { message: e.message }))
      .finally(() => { starting.current = false; });
  }, [status, jobId]);

  // 2초마다 작업 상태 확인. 분석 완료 뒤에도 결과 숫자를 보여 주려고 한 번은 읽는다
  useEffect(() => {
    if (!jobId) return;
    let stopped = false;
    let timer;
    const tick = async () => {
      try {
        const j = await getJob(jobId);
        if (stopped) return;
        setJob(j);
        setError(null);
        if (j.status === 'done') {
          if (status === 'analyzing') {
            // 목차 정리: 서버에 AI 트리를 만들게 한다. 실패하면 규칙 트리로 보이고 안내한다
            setTreeState('running');
            try {
              const tree = await getTree({ ai: true });
              setTreeUsage(tree.meta?.ai_usage ?? null);
              if (tree.meta?.source === 'rules') {
                setTreeNotice(tree.notes?.[0] ?? 'AI 목차 정리에 실패해 규칙으로 묶었어요.');
              }
            } catch (e) {
              setTreeUsage(null);
              setTreeNotice(`AI 목차 정리에 실패해 규칙 목차로 보여 드려요. (${e.message})`);
            }
            if (stopped) return;
            setTreeState('done');
            const sel = await getSelection();
            transition('ANALYZE_SUCCESS', { selection: sel });
          }
          return;
        }
        if (j.status === 'failed' || j.status === 'canceled') {
          if (status === 'analyzing') {
            transition('ANALYZE_FAIL', { message: j.error || (j.status === 'canceled' ? '분석이 취소됐어요.' : '분석에 실패했어요.') });
          }
          return;
        }
      } catch (e) {
        if (stopped) return;
        // 404: 서버가 다시 켜져 작업이 사라짐 → 새로고침 복원 로직이 S1로 보낸다. 그 외는 잠시 후 다시 시도
        setError(e.status === 404 ? '분석 작업을 찾을 수 없어요. 서버가 다시 시작됐을 수 있어요.' : `서버 연결 확인 중… (${e.message})`);
      }
      if (!stopped && status === 'analyzing') timer = setTimeout(tick, POLL_MS);
    };
    tick();
    return () => { stopped = true; clearTimeout(timer); };
  }, [jobId, status]);

  useEffect(() => {
    if (status !== 'analyzing') return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [status]);

  const treeRunning = job?.status === 'done' && treeState !== 'done';
  const done = status === 'analyzed' || (job?.status === 'done' && treeState === 'done');
  const percent = done ? 100 : treeRunning ? 99 : Math.floor(job?.progress ?? 0);
  const started = job?.started_at ? Date.parse(job.started_at) : null;
  const finished = job?.finished_at ? Date.parse(job.finished_at) : null;
  const elapsed = job?.metrics?.elapsed_sec
    ?? (started ? Math.max(0, Math.floor(((finished ?? now) - started) / 1000)) : 0);
  const cur = done ? REAL_STEPS.length : treeRunning ? TREE_STEP : realStepIndex(job);

  return {
    percent,
    elapsed,
    steps: REAL_STEPS.map((s, i) => ({ label: s.label, state: i < cur ? 'done' : i === cur ? 'running' : 'waiting' })),
    message: error ?? (job?.status === 'queued' ? '다른 작업이 끝나기를 기다리는 중…'
      : treeRunning ? 'AI가 목차(장소 · 행동 흐름 · 세부 행동)를 정리하는 중… 1시간 영상은 1~2분 걸려요'
      : job?.message || ''),
    treeNotice,
    treeUsage,
    remaining: '창을 닫아도 분석은 서버에서 계속돼요',
    job,
    analysis,
  };
}

// ── 가운데 그림: 실제 모드는 서버 proxy 영상의 첫 장면, 없거나 못 읽으면 자리표시 ──
function currentClip(clips, job) {
  const named = clips.find(c => c.file && job?.message?.includes(c.file));
  return named ?? clips.find(c => c.proxy_url) ?? null;
}

function ClipFrame({ clip }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [clip?.proxy_url]);
  const box = { width: 260, height: 146, marginTop: 4 };
  if (!clip?.proxy_url || failed) {
    return (
      <div className="video" style={box}>
        <div className="floor" />
        <div className="p1" style={{ left: 66, top: 40, width: 40, height: 40 }} />
        <div className="p2" style={{ left: 150, top: 46, width: 36, height: 36 }} />
      </div>
    );
  }
  return (
    <div className="video" style={box} title={clip.file}>
      {/* #t=0.5: 첫 장면(검은 화면을 피하려고 0.5초) 한 장만 보이게. 재생하지 않는다 */}
      <video key={clip.proxy_url} src={`${clip.proxy_url}#t=0.5`} muted playsInline preload="metadata"
             onError={() => setFailed(true)}
             style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} />
    </div>
  );
}

// ── 하단 숫자 ──
function Stats({ items }) {
  if (!items) return null;
  return (
    <div className="stats">
      {items.map(([k, v, title]) => (
        <div key={k} title={title}><div className="lb">{k}</div><div className="num">{v}</div></div>
      ))}
    </div>
  );
}

function mockStats(mockData) {
  const s = mockData?.stats;
  if (!s) return null;
  return [['전체 길이', '60:00'], ['장면', s.scenes], ['문장', s.sentences], ['화자', s.speakers], ['이번 실행 비용', fmtKrw(s.cost_krw)]];
}

/** 캐시를 쓴 단계들을 처음 실행했을 때의 비용. 서버가 saved_by_stage {단계: {모델: [입력, 출력]}}를 줄 때만 */
function cacheSaving(usage) {
  const stages = usage?.saved_by_stage;
  if (!stages || !Object.keys(stages).length) return null;
  const parts = Object.entries(stages).map(([stage, tokens]) => [stage, geminiCost(tokens)]);
  const krw = parts.reduce((s, [, c]) => s + c.krw, 0);
  const detail = parts.map(([stage, c]) => `${stage} ${fmtKrw(c.krw)}`).join(' · ');
  return { krw, detail };
}

/** 실제 모드: 서버 분석 결과(analysis)와 비용 = 분석 작업(metrics.ai_usage) + 목차 정리(트리 meta.ai_usage).
 *  끝나기 전에는 '–' */
function realStats(analysis, job, clipSec, treeUsage) {
  const usage = job?.metrics?.ai_usage;
  const length = analysis ? analysis.clips.reduce((s, c) => s + c.duration, 0) : clipSec;
  const speakers = analysis ? new Set(analysis.lines.map(l => l.speaker).filter(Boolean)).size : null;
  // 이번 실행 비용 = 분석 작업 + 목차 정리(AI 트리) + 구조 편집에서 누른 AI 장면 선택(있으면). 마우스를 올리면 단계별로
  const selectUsage = getSelectUsage();
  const run = usage ? combinedCost([['분석', usage], ['목차 정리', treeUsage],
    ...(selectUsage ? [['AI 장면 선택', selectUsage]] : [])]) : null;
  const costTitle = run
    ? run.lines.join('\n').replace('목차 정리 ₩0 (AI를 쓰지 않음)',
      treeUsage === undefined ? '목차 정리 확인 중' : '목차 정리 ₩0 (AI를 쓰지 않음)')
    : undefined;
  const saving = cacheSaving(usage);
  const items = [
    ['전체 길이', fmtDuration(length)],
    ['장면', analysis ? analysis.scenes.length : '–'],
    ['문장', analysis ? analysis.lines.length : '–'],
    ['화자', speakers ? speakers : '–', speakers === 0 ? '화자 구분을 하지 않았어요' : undefined],
    ['이번 실행 비용', run ? fmtKrw(run.krw) : '–', costTitle],
  ];
  if (saving) items.push(['캐시 절약', fmtKrw(saving.krw), `캐시를 쓴 단계를 처음 실행했을 때 비용: ${saving.detail}`]);
  return items;
}

export default function AnalyzingScreen() {
  const { status, clips, analyzeError, analyzeJobId, setAnalyzeJobId, transition, navigate } = useProject();
  const progress = USE_MOCK
    ? useMockProgress(status, transition)                                  // eslint-disable-line react-hooks/rules-of-hooks
    : useJobProgress(status, transition, analyzeJobId, setAnalyzeJobId);   // eslint-disable-line react-hooks/rules-of-hooks
  const { percent, elapsed, steps, message, remaining, mockData, job, analysis, treeNotice, treeUsage } = progress;

  const retry = () => {
    setAnalyzeJobId(null);
    transition('RETRY_ANALYZE');
  };

  if (status === 'analyze_failed') {
    const failedClips = analyzeError?.failedClips ?? [];
    return (
      <div className="app-shell">
        <div className="progress-wrap" style={{ flex: 1, overflowY: 'auto' }}>
          <div className="progress-title" style={{ color: 'var(--color-danger)' }}>분석 실패</div>
          <div className="lb" style={{ marginBottom: 8, whiteSpace: 'pre-wrap' }}>
            {analyzeError?.message ?? '일부 클립 분석 중 오류가 발생했어요.'}
          </div>
          {failedClips.length > 0 ? failedClips.map(c => (
            <div key={c.id} className="warn row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <span>{c.file}</span>
              <div className="row" style={{ gap: 6 }}>
                <button onClick={() => transition('SKIP_CLIP', { clipId: c.id })}>이 클립 빼고 진행</button>
                <button className="btn-primary" onClick={retry}>다시 시도</button>
              </div>
            </div>
          )) : (
            <div className="row" style={{ gap: 6 }}>
              {!USE_MOCK && <button onClick={() => transition('RESET')}>처음으로</button>}
              <button className="btn-primary" onClick={retry}>다시 시도</button>
            </div>
          )}
        </div>
        <BottomBar left={null} right={null} />
      </div>
    );
  }

  const result = job?.result;
  const totalSec = clips.reduce((s, c) => s + c.duration, 0);

  return (
    <div className="app-shell">

      <div className="progress-wrap" style={{ flex: 1, overflowY: 'auto' }}>
        <div className="progress-title">
          {percent >= 100 ? '② AI 분석 완료' : <>② AI 분석 중<span className="dots">…</span></>}
          <span className="lb" style={{ marginLeft: 10, fontWeight: 400 }}>경과 {fmtMinSec(elapsed)}</span>
        </div>

        <div className="row" style={{ justifyContent: 'center', flexWrap: 'wrap' }}>
          {steps.map((s, i) => (
            <Chip key={i} variant={s.state === 'done' ? 'done' : s.state === 'running' ? 'on' : 'default'}>
              {s.state === 'done' ? '✓ ' : ''}{s.label}
            </Chip>
          ))}
        </div>

        <ClipFrame clip={USE_MOCK ? null : currentClip(clips, job)} />
        {message && status !== 'analyzed' && <div className="lb">{message}</div>}
        {treeNotice && <div className="warn" style={{ width: 'min(540px, 100%)' }}>{treeNotice}</div>}

        <div style={{ width: 'min(540px, 100%)' }}>
          <div className="row lb" style={{ justifyContent: 'space-between' }}>
            <span>전체 진행</span>
            <b style={{ color: 'var(--color-text)' }}>{percent}%</b>
          </div>
          <ProgressBar percent={percent} height={10} />
          <div className="lb" style={{ marginTop: 6, textAlign: 'center' }}>
            {status === 'analyzed' ? '분석이 완료됐어요!' : `${remaining}`}
          </div>
        </div>

        {mockData && (
          <details style={{ width: '100%', borderTop: '1px solid var(--color-border)', padding: '10px 0' }}>
            <summary>자세히 보기 (클립별 진행 · AI가 발견한 것)</summary>
            <div className="split" style={{ gridTemplateColumns: '1fr 1fr', gap: 16, marginTop: 10 }}>
              <ClipProgressTable clipProgress={mockData.clips} />
              <AnalysisLogList logs={mockData.logs} stats={mockData.stats} />
            </div>
          </details>
        )}
        {!USE_MOCK && result?.warnings?.length > 0 && (
          <details open={result.warnings.some(w => w.startsWith('받아쓰기 실패'))}
            style={{ width: '100%', borderTop: '1px solid var(--color-border)', padding: '10px 0' }}>
            <summary>분석 경고 {result.warnings.length}개</summary>
            <ul className="lb">{result.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
          </details>
        )}
      </div>

      <BottomBar
        left={<Stats items={USE_MOCK ? mockStats(mockData) : realStats(analysis, job, totalSec, treeUsage)} />}
        right={
          <button
            className="btn-primary"
            disabled={status !== 'analyzed'}
            onClick={() => navigate('s4')}
          >
            구조 편집 시작 →
          </button>
        }
      />
    </div>
  );
}
