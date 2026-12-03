import { useCallback, useEffect, useState } from 'react';
import { useProject } from '../../state/ProjectContext.jsx';
import { getTree, getSelection, selectAuto, getPlanView, saveSelection, savePlanRanges, startRender, USE_MOCK } from '../../api/index.js';
import { toggle, setLock, getTotalSec, findNodePath } from '../../logic/selection.js';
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
  const [compressNote, setCompressNote] = useState(null);    // AI로 목표 분량 채우기 결과 문구 { tone, text }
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

  // aiPlan: AI 선택 직후에는 서버가 고른 Beat 계획을 그대로 렌더한다 { planSec, beats }.
  // 사용자가 L4를 직접 켜고 끄거나 잠그면(updateNodes 기본) null → 켠 L4 구간(ranges)으로 렌더
  const aiPlan = selection?.aiPlan ?? null;
  const updateNodes = useCallback((newNodes, nextAiPlan = null) => {
    const newSel = { ...selection, nodes: newNodes, aiPlan: nextAiPlan };
    if (status === 'rendered') {
      transition('CHANGE_SELECTION', newSel);
    } else {
      setSelection(newSel);
    }
    saveSelection(newSel);
  }, [selection, status, transition, setSelection]);

  const handleToggle = (nodeId) => {
    setCompressNote(null);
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
    setCompressNote(null);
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

  // AI로 목표 분량 채우기 (12-04): 서버 POST /select (Gemini 장면 점수 + 동적계획법) → L4 켜기/끄기.
  // S2 한 줄 설명·편집 의도, 목표 분량, 꼭 넣기 잠금을 보낸다. 실패하면 선택을 바꾸지 않는다
  const handleAICompress = async () => {
    setAiLoading(true);
    setCompressNote({ tone: 'muted', text: '서버에서 장면 점수(Gemini)와 분량 계산 중 · 1시간 영상은 수십 초 걸려요' });
    try {
      const r = await selectAuto(selection, treeData);
      const filled = getTotalSec(r.nodes, treeData ?? { tree: [] });
      if (r.engine === 'mock') {
        updateNodes(r.nodes);
        setCompressNote({ tone: 'warning', text: `mock: 화면 안 계산(짧은 장면부터) ${fmtDuration(filled)} / 목표 ${targetLabel}` });
        return;
      }
      // 꼭 빼기를 화면에서 끈 경우에는 서버 계획과 화면이 달라지므로 켠 장면(ranges)으로 렌더한다
      const keepServerPlan = !r.excludedByLock && r.planSec != null;
      updateNodes(r.nodes, keepServerPlan ? { planSec: r.planSec, beats: r.beatCount } : null);
      const parts = [
        `AI 선택(${r.engine === 'ai' ? 'AI 점수' : '규칙 점수'}): 장면 ${r.onIds.length}개 표시`,
        keepServerPlan
          ? `렌더될 길이 ${fmtDuration(r.planSec)} / 목표 ${targetLabel} (AI가 고른 구간 ${r.beatCount}개 그대로)`
          : `켠 장면 ${fmtDuration(filled)} / 목표 ${targetLabel}`,
        r.excludedByLock ? `꼭 빼기 ${r.excludedByLock}개는 서버 계산 뒤 화면에서 꺼서, 켠 장면 기준으로 렌더해요` : null,
        !r.userPrompt ? '편집 의도 없음(재미·정보·감정 위주)' : null,
      ].filter(Boolean);
      const warn = r.warnings.length > 0 || r.engine !== 'ai';
      setCompressNote({
        tone: warn ? 'warning' : 'muted',
        text: parts.join(' · ') + (r.warnings.length ? ` · ⚠ ${r.warnings.join(' / ')}` : ''),
      });
    } catch (e) {
      setCompressNote({ tone: 'danger', text: `AI 선택을 하지 못했어요 (${e.message}). 선택은 바뀌지 않았어요.` });
    } finally {
      setAiLoading(false);
    }
  };

  const breadcrumb = selectedPath.filter(Boolean);

  // 렌더 (실제 모드): 예상 길이 확인 → 렌더 시작 → 편집 화면.
  //   AI 선택 직후(aiPlan): 서버에 저장된 Beat 계획(selection.mode="auto")을 그대로
  //   그 밖: 켜진 L4 → 서버 계획(selection.mode="ranges")
  const renderErrors = (renderPrep?.issues ?? []).filter(i => i.level === 'error').map(i => i.message);
  const prepareRender = async () => {
    setRenderPrep({ loading: true });
    try {
      if (aiPlan) {
        const view = await getPlanView();
        if (view.plan?.selection?.mode === 'auto') {
          setRenderPrep({ plan: view.plan, issues: view.issues ?? [], source: 'ai' });
          return;
        }
      }
      const view = await savePlanRanges(selection, treeData);
      setRenderPrep({ plan: view.plan, issues: view.issues ?? [], source: 'ranges' });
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
          planSec={aiPlan?.planSec ?? null}
          onSceneClick={handleTimelineSceneClick}
          info={
            compressNote
              ? <span className="lb" title={compressNote.text}
                      style={{ color: compressNote.tone === 'muted' ? undefined : `var(--color-${compressNote.tone})` }}>
                  {compressNote.text}
                </span>
              : treeNote && breadcrumb.length === 0
              ? <span className="lb" style={{ color: 'var(--color-warning)' }}>{treeNote}</span>
              : breadcrumb.length > 0
              ? <span className="lb">선택: {breadcrumb.join(' › ')}</span>
              : <span className="lb">Space 켜기/끄기 · ↑↓←→ 이동 · 우클릭 꼭 넣기/빼기</span>
          }
          actions={
            <>
              <button onClick={handleAICompress} disabled={aiLoading || !targetSec || !treeData}
                      title={!targetSec ? 'S2에서 목표 분량을 정하세요' : '서버가 편집 의도·목표 분량·꼭 넣기 잠금으로 장면을 골라요 (Gemini 사용)'}>
                {aiLoading ? 'AI가 장면을 고르는 중…' : 'AI로 목표 분량 채우기'}
              </button>
              <button className="btn-primary" disabled={aiLoading}
                      onClick={USE_MOCK ? () => transition('START_RENDER') : prepareRender}>렌더 →</button>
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
                    {renderPrep.source === 'ai'
                      ? <><span className="lb">렌더할 계획</span><span>AI가 고른 구간 {renderPrep.plan.selection?.beat_ids?.length ?? 0}개 그대로</span></>
                      : <><span className="lb">고른 장면</span><span>{fmtDuration(onTotal)}</span></>}
                    <span className="lb">예상 결과 길이</span>
                    <b>{fmtDuration(renderPrep.plan.duration)} <span className="lb" style={{ fontWeight: 400 }}>(목표 {targetLabel})</span></b>
                  </div>
                  <div className="lb" style={{ lineHeight: 1.6 }}>미리보기 화질(960×540)로 만들어요.</div>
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
