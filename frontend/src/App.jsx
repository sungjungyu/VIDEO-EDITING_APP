import { useProject } from './state/ProjectContext.jsx';
import AppHeader        from './components/common/AppHeader.jsx';
import EditorScreen     from './components/editor/EditorScreen.jsx';
import ClipImport       from './components/s1/ClipImport.jsx';
import RequestScreen    from './components/s2/RequestScreen.jsx';
import AnalyzingScreen  from './components/s3/AnalyzingScreen.jsx';
import StructureEditor  from './components/s4/StructureEditor.jsx';
import ErrorBoundary    from './components/common/ErrorBoundary.jsx';

// 위쪽 고정(로고 + 4단계) + 아래만 단계별로 교체 (11-15 미팅). S5 렌더·S5-1 결과·내보내기 단계는 없앴고,
// 렌더 진행과 결과는 가편집 화면(editor)에서 본다.
const SCREENS = {
  editor: EditorScreen,
  s1:     ClipImport,
  s2:     RequestScreen,
  s3:     AnalyzingScreen,
  s4:     StructureEditor,
};

export default function App() {
  const { currentScreen } = useProject();
  const Screen = SCREENS[currentScreen];
  // 편집 화면(맨 앞 빈 상태·맨 뒤 가편집 적용)은 자기 상단 바가 있는 전체 화면 (캡컷 PC 편집 화면 배치)
  if (currentScreen === 'editor') {
    return <ErrorBoundary key="editor"><EditorScreen /></ErrorBoundary>;
  }
  return (
    <div className="app-frame">
      <AppHeader />
      <main className="app-main">
        <ErrorBoundary key={currentScreen}>
          {Screen ? <Screen /> : <div>알 수 없는 화면: {currentScreen}</div>}
        </ErrorBoundary>
      </main>
    </div>
  );
}
