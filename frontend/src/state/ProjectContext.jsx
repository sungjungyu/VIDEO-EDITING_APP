import { createContext, useContext, useState, useRef, useEffect, useCallback } from 'react';
import { getProjectSync, saveProject, checkProject, deleteProject, USE_MOCK } from '../api/index.js';

const ProjectContext = createContext(null);

// 화면: editor(가편집, 시작·결과 화면) · s1(영상 올리기) · s2(요청) · s3(AI 분석) · s4(구조 편집)
// 11-15 미팅: 빈 가편집 화면에서 시작하고, 렌더 진행·결과도 가편집 화면에서 본다 (S5·S5-1 화면 삭제)
export const STATUS_TO_SCREEN = {
  created:        'editor',
  clips_ready:    's2',
  analyzing:      's3',
  analyze_failed: 's3',
  analyzed:       's4',
  rendering:      'editor',
  render_failed:  'editor',
  rendered:       'editor',
};

const ALLOWED_SCREENS = {
  created:        ['editor', 's1'],
  clips_ready:    ['editor', 's1', 's2'],
  analyzing:      ['s3'],
  analyze_failed: ['s3'],
  analyzed:       ['editor', 's1', 's2', 's3', 's4'],  // s3: 분석 완료 후 화면에 머물 수 있음
  rendering:      ['editor'],
  render_failed:  ['editor', 's4'],
  rendered:       ['editor', 's1', 's2', 's4'],
};

// state × action → next state
const VALID_TRANSITIONS = {
  created:        { ADD_CLIPS: 'clips_ready', RESET: 'created' },
  clips_ready:    { ADD_CLIPS: 'clips_ready', CLEAR_CLIPS: 'created', CONFIRM_REQUEST: 'analyzing', RESET: 'created' },
  analyzing:      { ANALYZE_SUCCESS: 'analyzed', ANALYZE_FAIL: 'analyze_failed', RESET: 'created' },
  analyze_failed: { RETRY_ANALYZE: 'analyzing', SKIP_CLIP: 'analyzing', RESET: 'created' },
  analyzed: {
    CHANGE_CLIPS:     'clips_ready',
    CHANGE_REQUEST:   'analyzed',
    CHANGE_STYLE:     'analyzed',
    CHANGE_SELECTION: 'analyzed',
    START_RENDER:     'rendering',
    RESET:            'created',
  },
  rendering: {
    RENDER_SUCCESS: 'rendered',
    RENDER_FAIL:    'render_failed',
    CANCEL_RENDER:  'analyzed',
    RESET:          'created',
  },
  render_failed: { BACK_TO_EDITOR: 'analyzed', START_RENDER: 'rendering', RESET: 'created' },   // 다시 시도 (12-04)
  rendered: {
    CHANGE_CLIPS:     'clips_ready',
    CHANGE_REQUEST:   'analyzed',
    CHANGE_STYLE:     'rendered',
    CHANGE_SELECTION: 'analyzed',
    START_RENDER:     'rendering',
    RESET:            'created',
  },
};

// screen to navigate to after each action; omitted = screen stays as-is
// ANALYZE_SUCCESS / RENDER_SUCCESS intentionally omitted:
// status changes but the progress screen stays visible until the user clicks the button.
const ACTION_SCREEN = {
  ADD_CLIPS:        's2',
  CLEAR_CLIPS:      's1',
  CONFIRM_REQUEST:  's3',
  ANALYZE_FAIL:     's3',
  RETRY_ANALYZE:    's3',
  SKIP_CLIP:        's3',
  CHANGE_CLIPS:     's1',
  START_RENDER:     'editor',
  RENDER_FAIL:      'editor',
  CANCEL_RENDER:    's4',
  BACK_TO_EDITOR:   's4',
  RESET:            'editor',
};

export function ProjectProvider({ children }) {
  const stored     = getProjectSync();
  const initStatus = stored.status ?? 'created';
  const initScreen = (() => {
    const hash    = window.location.hash.slice(1);
    const allowed = ALLOWED_SCREENS[initStatus] ?? ['editor'];
    return allowed.includes(hash) ? hash : (STATUS_TO_SCREEN[initStatus] ?? 'editor');
  })();

  const [status,         setStatus]         = useState(initStatus);
  const [currentScreen,  setCurrentScreen]  = useState(initScreen);
  const [clips,          setClips]          = useState(stored.clips ?? []);
  const [judgmentRules,  setJudgmentRules]  = useState(stored.judgmentRules ?? null);
  const [executionRules, setExecutionRules] = useState(stored.executionRules ?? null);
  const [selection,      setSelection]      = useState(stored.selection ?? null);
  const [analyzeError,   setAnalyzeError]   = useState(stored.analyzeError ?? null);
  const [renderError,    setRenderError]    = useState(null);
  // 실제 API 모드: S2 요청(한 줄 설명·목표 분량)과 분석 작업 id. 새로고침해도 이어서 폴링한다
  const [request,        setRequest]        = useState(stored.request ?? null);
  const [analyzeJobId,   setAnalyzeJobId]   = useState(stored.analyzeJobId ?? null);
  // 렌더 작업 id: START_RENDER에 실어 보내고, 가편집 화면이 폴링한다 (새로고침해도 이어서)
  const [renderJobId,    setRenderJobId]    = useState(stored.renderJobId ?? null);
  // 화면 위에 한 번 보여 줄 안내 (예: 서버 재시작으로 프로젝트가 지워짐)
  // ?project= 로 열기에 실패했으면 그 안내로 시작 (main.jsx). 지우기는 effect에서 (StrictMode는 초기화를 두 번 부른다)
  const [notice,         setNotice]         = useState(() => {
    try { return sessionStorage.getItem('vibecut_open_notice'); } catch { return null; }
  });
  useEffect(() => { try { sessionStorage.removeItem('vibecut_open_notice'); } catch { /* 없음 */ } }, []);

  const statusRef = useRef(initStatus);
  useEffect(() => { statusRef.current = status; }, [status]);

  // Keep URL hash in sync with current screen
  useEffect(() => {
    if (window.location.hash.slice(1) !== currentScreen) {
      window.location.hash = currentScreen;
    }
  }, [currentScreen]);

  // Handle hash changes: browser back/forward AND manual URL-bar edits
  useEffect(() => {
    const onHash = () => {
      const hash    = window.location.hash.slice(1);
      const allowed = ALLOWED_SCREENS[statusRef.current] ?? ['editor'];
      if (allowed.includes(hash)) {
        setCurrentScreen(hash);
      } else {
        // redirect to the canonical screen for this status
        window.location.hash = STATUS_TO_SCREEN[statusRef.current] ?? 'editor';
      }
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Persist status (+ clips for restart continuity) on every change
  useEffect(() => {
    saveProject({ status, clips, request, analyzeJobId, analyzeError, renderJobId });
  }, [status, clips, request, analyzeJobId, analyzeError, renderJobId]);

  // 새로고침 복원 (실제 API): 서버가 다시 켜져 프로젝트가 지워졌으면(404) S1로 돌려보내고 안내한다
  useEffect(() => {
    if (USE_MOCK || initStatus === 'created') return;
    checkProject().then((alive) => {
      if (alive) return;
      transitionRef.current('RESET', { keepServer: true });
      setNotice('서버가 다시 시작되어 올린 영상과 분석 결과가 지워졌어요. 영상을 다시 올려 주세요.');
    }).catch(() => {
      setNotice('서버에 연결할 수 없어요. 서버(vibecut serve)가 켜져 있는지 확인해 주세요.');
    });
  }, []);

  // navigate: moves to a screen without changing status (must be in ALLOWED_SCREENS)
  const navigate = useCallback((screen) => {
    const allowed = ALLOWED_SCREENS[statusRef.current] ?? ['editor'];
    if (!allowed.includes(screen)) {
      console.warn(`[navigate] screen "${screen}" not allowed in status "${statusRef.current}"`);
      return;
    }
    setCurrentScreen(screen);
  }, []);

  // transition: the single entry point for all status changes
  const transition = useCallback((action, payload) => {
    const curStatus = statusRef.current;
    const allowed   = VALID_TRANSITIONS[curStatus];
    if (!allowed?.[action]) {
      console.warn(`[transition] invalid: ${curStatus} + ${action}`);
      return;
    }
    const nextStatus = allowed[action];

    // Data side effects
    switch (action) {
      case 'ADD_CLIPS':
        if (payload) setClips(payload);
        break;
      case 'CLEAR_CLIPS':
      case 'CHANGE_CLIPS':
        setClips(payload ?? []);
        setSelection(null);
        break;
      case 'CONFIRM_REQUEST':
        if (payload) setJudgmentRules(payload);
        setAnalyzeJobId(null);   // 새 분석을 시작한다 (예전 작업 결과를 다시 읽지 않게)
        setAnalyzeError(null);
        break;
      case 'ANALYZE_SUCCESS':
        if (payload?.selection) setSelection(payload.selection);
        setAnalyzeError(null);
        break;
      case 'ANALYZE_FAIL':
        setAnalyzeError(payload ?? null);
        break;
      case 'RETRY_ANALYZE':
        setAnalyzeError(null);
        setAnalyzeJobId(null);
        break;
      case 'SKIP_CLIP':
        setAnalyzeError(null);
        if (payload?.clipId) setClips(prev => prev.filter(c => c.id !== payload.clipId));
        break;
      case 'CHANGE_REQUEST':
        if (payload) setJudgmentRules(payload);
        break;
      case 'CHANGE_STYLE':
        if (payload) setExecutionRules(payload);
        break;
      case 'CHANGE_SELECTION':
        if (payload) setSelection(payload);
        break;
      case 'START_RENDER':
        setRenderError(null);
        setRenderJobId(payload?.jobId ?? null);
        break;
      case 'RENDER_SUCCESS':
        setRenderError(null);
        break;
      case 'RENDER_FAIL':
        setRenderError(payload ?? null);
        break;
      case 'CANCEL_RENDER':
      case 'BACK_TO_EDITOR':
        setRenderError(null);
        break;
      case 'RESET':
        setClips([]);
        setSelection(null);
        setJudgmentRules(null);
        setExecutionRules(null);
        setAnalyzeError(null);
        setRenderError(null);
        setRequest(null);
        setAnalyzeJobId(null);
        setRenderJobId(null);
        setNotice(null);
        if (!payload?.keepServer) deleteProject();
        break;
      default: break;
    }

    setStatus(nextStatus);
    if (ACTION_SCREEN[action]) setCurrentScreen(ACTION_SCREEN[action]);
  }, []);
  const transitionRef = useRef(transition);

  return (
    <ProjectContext.Provider value={{
      status, currentScreen,
      clips, setClips,
      judgmentRules, setJudgmentRules,
      executionRules, setExecutionRules,
      selection, setSelection,
      analyzeError, renderError,
      request, setRequest,
      analyzeJobId, setAnalyzeJobId,
      renderJobId,
      notice, setNotice,
      transition, navigate,
    }}>
      {children}
    </ProjectContext.Provider>
  );
}

export const useProject = () => useContext(ProjectContext);
