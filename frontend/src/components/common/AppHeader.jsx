import { useProject } from '../../state/ProjectContext.jsx';

// 위쪽 고정 바: 로고 + 4단계. 아래 내용만 단계별로 바뀐다 (11-15 미팅 화면 구조)
const STEPS = [
  { label: '① 영상 올리기', screens: ['s1'] },
  { label: '② AI 분석',     screens: ['s2', 's3'] },
  { label: '③ 구조 편집',   screens: ['s4'] },
  { label: '④ 결과 확인',   screens: [] },          // 가편집 화면에서 렌더 중·후
];
const DONE_BY_STATUS = {                           // 상태별로 끝난 단계 수
  created: 0, clips_ready: 1, analyzing: 1, analyze_failed: 1, analyzed: 2,
  rendering: 3, render_failed: 3, rendered: 4,
};

export function currentStep(screen, status) {
  if (screen === 'editor') return ['rendering', 'rendered', 'render_failed'].includes(status) ? 3 : -1;
  return STEPS.findIndex(s => s.screens.includes(screen));
}

export default function AppHeader() {
  const { currentScreen, status, transition } = useProject();
  const cur = currentStep(currentScreen, status);
  const done = DONE_BY_STATUS[status] ?? 0;

  const handleReset = () => {
    if (!window.confirm('처음부터 다시 시작할까요? 현재 작업이 모두 지워집니다.')) return;
    transition('RESET');
  };

  return (
    <header className="app-header">
      <span className="app-brand"><span className="logo">V</span>VIBE CUT</span>
      <nav className="app-steps" aria-label="단계">
        {STEPS.map((step, i) => (
          <span key={step.label} className={`app-step${i === cur ? ' current' : ''}${i < done && i !== cur ? ' done' : ''}`}
                aria-current={i === cur ? 'step' : undefined}>
            {i > 0 && <span className="app-step-sep">→</span>}
            {step.label}{i < done && i !== cur ? ' ✓' : ''}
          </span>
        ))}
      </nav>
      <span className="app-header-right">
        {status !== 'created' && <button onClick={handleReset} style={{ height: 30, fontSize: 12 }}>처음으로</button>}
      </span>
    </header>
  );
}
