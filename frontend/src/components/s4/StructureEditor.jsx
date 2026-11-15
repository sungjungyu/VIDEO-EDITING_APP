import { useCallback, useEffect, useState } from 'react';
import { useProject } from '../../state/ProjectContext.jsx';
import { getTree, getSelection, autoCompress, saveSelection, savePlanRanges, startRender, USE_MOCK } from '../../api/index.js';
import { toggle, setLock, getTotalSec, applyAISelection, findNodePath } from '../../logic/selection.js';
import { fmtDuration } from '../../utils/format.js';
import MillerColumns from './MillerColumns.jsx';
import DetailPanel from './DetailPanel.jsx';
import EditorTimeline from './EditorTimeline.jsx';

export default function StructureEditor() {
  const { status, selection, setSelection, transition } = useProject();
  const [treeData,     setTreeData]     = useState(null);
  const [selectedPath, setSelectedPath] = useState([null, null, null, null]);
  const [selectedScene, setSelectedScene] = useState(null);
  const [selectedNode,  setSelectedNode]  = useState(null);   // 상세 패널: 고른 노드 (L1~L4)
  const [bigView,       setBigView]       = useState(false);  // 크게 보기: L1~L3 열을 접고 영상·대사를 크게
  const [blockedMsg,   setBlockedMsg]   = useState('');
  const [aiLoading,    setAiLoading]    = useState(false);
  const [compressNote, setCompressNote] = useState('');      // 자동 채우기 결과 문구 (화면 임시 계산임을 알린다)
  const [renderPrep,   setRenderPrep]   = useState(null);    // 렌더 확인 창: { loading } | { plan, issues } | { error }

  useEffect(() => {
    getTree().then(setTreeData);
    if (selection == null) {
      getSelection().then(setSelection);
    }
  }, []);

  const sentences  = treeData?.sentences ?? [];
  const selNodes   = selection?.nodes ?? {};
  const targetSec  = selection?.target_sec;
  const targetLabel = targetSec != null ? fmtDuration(targetSec) : '—';
  const onTotal    = getTotalSec(selNodes, treeData ?? { tree: [] });

  const updateNodes = useCallback((newNodes) => {
    const newSel = { ...selection, nodes: newNodes };
    if (status === 'rendered') {
      transition('CHANGE_SELECTION', newSel);
    } else {
      setSelection(newSel);
    }
    saveSelection(newSel);
  }, [selection, status, transition, setSelection]);

  const handleToggle = (nodeId) => {
    setCompressNote('');
    const { nodes: newNodes, blocked, lock } = toggle(selNodes, nodeId, treeData ?? { tree: [] });
    if (blocked) {
      // Determine lock type from the current node's state
      const existingLock = selNodes[nodeId]?.lock;
      const msg = existingLock === 'must_include'
        ? '꼭 넣기로 잠긴 장면이에요'
        : existingLock === 'must_exclude'
          ? '꼭 빼기로 잠긴 장면이에요'
          : '잠긴 장면이에요';
      setBlockedMsg(msg);
      setTimeout(() => setBlockedMsg(''), 2000);
      return;
    }
    updateNodes(newNodes);
  };

  const handleLock = (nodeId, lockType) => {
    setCompressNote('');
    const newNodes = setLock(selNodes, nodeId, lockType, treeData ?? { tree: [] });
    updateNodes(newNodes);
  };

  const handleSelectAt = (colIdx, node) => {
    const newPath = [...selectedPath];
    newPath[colIdx] = node.id;
    for (let i = colIdx + 1; i < 4; i++) newPath[i] = null;
    setSelectedPath(newPath);
    setSelectedNode(node);
    if (node.level === 'scene') setSelectedScene(node);
    else setSelectedScene(null);
  };

  const handleTimelineSceneClick = (sceneId) => {
    if (!treeData) return;
    const path = findNodePath(sceneId, treeData);
    if (!path) return;
    // path is [topicId, taskId?, situationId?, sceneId] (up to 4 levels)
    const newPath = [null, null, null, null];
    path.forEach((id, i) => { if (i < 4) newPath[i] = id; });
    setSelectedPath(newPath);
    // Find the scene node
    function findNode(arr, id) {
      for (const n of arr) {
        if (n.id === id) return n;
        const found = findNode(n.children ?? [], id);
        if (found) return found;
      }
      return null;
    }
    const sceneNode = findNode(treeData.tree ?? [], sceneId);
    setSelectedScene(sceneNode ?? null);
    setSelectedNode(sceneNode ?? null);
  };

  const handleAICompress = async () => {
    setAiLoading(true);
    try {
      const result = await autoCompress(selection, treeData);
      const newNodes = applyAISelection(selNodes, result);
      updateNodes(newNodes);
      const filled = getTotalSec(newNodes, treeData ?? { tree: [] });
      setCompressNote(`임시 계산(화면 안에서 짧은 장면부터 채움): ${fmtDuration(filled)} / 목표 ${targetLabel} · 서버 계산 연결 예정`);
    } finally {
      setAiLoading(false);
    }
  };

  const breadcrumb = selectedPath.filter(Boolean);

  // 렌더 (실제 모드): 켜진 L4 → 서버 계획(selection.mode="ranges") → 예상 길이 확인 → 렌더 시작 → 가편집 화면
  const renderErrors = (renderPrep?.issues ?? []).filter(i => i.level === 'error').map(i => i.message);
  const prepareRender = async () => {
    setRenderPrep({ loading: true });
    try {
      const view = await savePlanRanges(selection, treeData);
      setRenderPrep({ plan: view.plan, issues: view.issues ?? [] });
    } catch (e) {
      setRenderPrep({ error: `편집 계획을 만들지 못했어요. (${e.message})` });
    }
  };
  const beginRender = async () => {
    setRenderPrep(p => ({ ...p, starting: true }));
    try {
      const job = await startRender('preview');
      setRenderPrep(null);
      transition('START_RENDER', { jobId: job.job_id });
    } catch (e) {
      setRenderPrep(p => ({ ...p, starting: false, error: `렌더를 시작하지 못했어요. (${e.message})` }));
    }
  };
  // 실제 모드에서 규칙 트리를 받았으면 (AI 목차 정리 실패) 안내한다. mock 트리에는 meta가 없다
  const treeNote = treeData?.notes?.[0]
    ?? (treeData?.meta?.source === 'rules' ? 'AI 목차 정리에 실패해 규칙으로 묶은 목차예요. 장소·흐름 이름이 거칠 수 있어요.' : null);

  return (
    <div className="app-shell fill">

      <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateRows: 'minmax(0, 1fr) auto', overflow: 'hidden' }}>
        <div style={{ display: 'grid', gridTemplateColumns: bigView ? '24% 76%' : '60% 40%', gridTemplateRows: 'minmax(0, 1fr)', minHeight: 0, overflow: 'hidden' }}>
          <MillerColumns
            treeData={treeData}
            selectedPath={selectedPath}
            selectionNodes={selNodes}
            onSelectAt={handleSelectAt}
            onToggle={handleToggle}
            onLock={handleLock}
            sceneOnly={bigView}
          />
          <DetailPanel
            scene={selectedScene}
            node={selectedNode}
            sentences={sentences}
            selectionNodes={selNodes}
            big={bigView}
            onToggleBig={() => setBigView(v => !v)}
          />
        </div>
        <EditorTimeline
          treeData={treeData}
          selectionNodes={selNodes}
          selection={selection}
          selectedScene={selectedScene}
          totalSec={treeData?.duration || 3600}
          onSceneClick={handleTimelineSceneClick}
          info={
            compressNote
              ? <span className="lb" style={{ color: 'var(--color-warning)' }}>{compressNote}</span>
              : treeNote && breadcrumb.length === 0
              ? <span className="lb" style={{ color: 'var(--color-warning)' }}>{treeNote}</span>
              : breadcrumb.length > 0
              ? <span className="lb">선택: {breadcrumb.join(' › ')}</span>
              : <span className="lb">Space 켜기/끄기 · ↑↓←→ 이동 · 우클릭 꼭 넣기/빼기</span>
          }
          actions={
            <>
              <button onClick={handleAICompress} disabled={aiLoading}>
                {aiLoading ? 'AI 분석 중…' : 'AI로 목표 분량 채우기'}
              </button>
              <button className="btn-primary" onClick={USE_MOCK ? () => transition('START_RENDER') : prepareRender}>렌더 →</button>
            </>
          }
        />
      </div>


      {renderPrep && (
        <>
          <div className="modal-dim" onClick={() => !renderPrep.starting && setRenderPrep(null)} />
          <div className="modal">
            <div style={{ padding: '16px 16px 12px', fontWeight: 600 }}>가편집 영상 만들기</div>
            <div style={{ padding: '0 16px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {renderPrep.loading && <div className="lb">고른 장면으로 편집 계획을 계산하는 중…</div>}
              {renderPrep.error && <div className="warn">{renderPrep.error}</div>}
              {renderPrep.plan && (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: '110px 1fr', gap: '6px 12px' }}>
                    <span className="lb">고른 장면</span><span>{fmtDuration(onTotal)} <span className="lb">(목표 {targetLabel})</span></span>
                    <span className="lb">예상 결과 길이</span>
                    <b>{fmtDuration(renderPrep.plan.duration)}
                      {onTotal > 0 && <span className="lb" style={{ fontWeight: 400 }}> ({Math.round((renderPrep.plan.duration / onTotal - 1) * 100)}%)</span>}</b>
                  </div>
                  <div className="lb" style={{ lineHeight: 1.6 }}>
                    고른 장면 안에서 AI가 자르기로 한 문장과 긴 쉼을 정리해서, 보통 고른 길이보다 10~15% 짧아져요.
                    미리보기 화질(960×540)로 만들어요.
                  </div>
                  {renderErrors.length > 0 && <div className="warn">{renderErrors.join(' / ')}</div>}
                </>
              )}
            </div>
            <div className="bottom-bar">
              <button onClick={() => setRenderPrep(null)} disabled={renderPrep.starting}>취소</button>
              <button className="btn-primary" onClick={beginRender}
                      disabled={!renderPrep.plan || renderErrors.length > 0 || renderPrep.starting}>
                {renderPrep.starting ? '시작하는 중…' : '렌더 시작'}
              </button>
            </div>
          </div>
        </>
      )}

      {blockedMsg && (
        <div style={{
          position: 'fixed',
          bottom: 64,
          left: '50%',
          transform: 'translateX(-50%)',
          background: 'var(--color-warning-bg)',
          border: '1px solid var(--color-warning-border)',
          color: 'var(--color-warning)',
          padding: '6px 16px',
          borderRadius: 6,
          fontSize: 13,
          zIndex: 100,
        }}>
          {blockedMsg}
        </div>
      )}
    </div>
  );
}
