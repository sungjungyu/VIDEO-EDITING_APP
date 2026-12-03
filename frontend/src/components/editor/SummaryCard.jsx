import { Fragment } from 'react';
import { fmtDuration } from '../../utils/format.js';
import { fmtKrw } from '../../utils/cost.js';

// 가편집 요약 카드 (12-04): 렌더가 끝나 결과가 편집 화면에 깔릴 때 위에 띄운다. 숫자는 buildSummary(실제 결과)만.
const NONE = '기록 없음';
const sec = (v) => (v == null ? NONE : v < 60 ? `${v.toFixed(1)}초` : `${Math.floor(v / 60)}분 ${Math.round(v % 60)}초`);

export default function SummaryCard({ s, onClose }) {
  const total = s.byL1.reduce((a, b) => a + b.sec, 0) || 1;
  return (
    <>
      <div className="cc-dim" />
      <div className="cc-summary" role="dialog" aria-label="가편집 요약">
        <div className="cc-summary-head">
          <div>
            <div className="cc-summary-title">가편집 요약</div>
            <div className="cc-summary-sub">AI가 만든 가편집본이 편집 화면 타임라인에 깔렸어요</div>
          </div>
        </div>

        <div className="cc-summary-hero">
          <div><span>원본</span><b>{s.sourceSec != null ? fmtDuration(s.sourceSec) : NONE}</b></div>
          <div className="cc-arrow">→</div>
          <div><span>가편집본</span><b className="accent">{s.resultSec != null ? fmtDuration(s.resultSec) : NONE}</b></div>
          <div className="cc-hero-meta">
            목표 {s.targetSec != null ? fmtDuration(s.targetSec) : NONE} · 결과 {s.resultSec != null ? fmtDuration(s.resultSec) : NONE}
            {' · '}오차 {s.errorPct != null ? `${s.errorPct >= 0 ? '+' : ''}${s.errorPct.toFixed(1)}%` : NONE}
          </div>
        </div>

        <div className="cc-summary-grid">
          <section>
            <h4>편집 의도</h4>
            <p className="cc-quote">{s.oneLine ?? NONE}</p>
            {s.intent && <p className="cc-quote small">{s.intent}</p>}
            <p className="cc-note">
              {s.mustCount != null ? <>요청의 "꼭 넣기"를 반영한 장면 <b>{s.mustCount}개</b></>
                : s.selectionMode === 'ranges' ? '직접 고른 장면으로 만들었어요 (AI 장면 선택 결과를 쓰지 않음)' : NONE}
            </p>
          </section>

          <section>
            <h4>목차 구조</h4>
            {s.counts ? (
              <div className="cc-counts">
                {[['장소', s.counts.l1], ['흐름', s.counts.l2], ['상황', s.counts.l3], ['장면', s.counts.l4]].map(([k, v]) => (
                  <div key={k}><b>{v}</b><span>{k}</span></div>
                ))}
              </div>
            ) : <p className="cc-note">{NONE}</p>}
          </section>

          <section>
            <h4>장소별 결과 분량</h4>
            {s.byL1.length ? s.byL1.map(r => (
              <div key={r.name} className="cc-bar-row">
                <span className="cc-bar-name" title={r.name}>{r.name}</span>
                <span className="cc-bar"><i style={{ width: `${(r.sec / total) * 100}%` }} /></span>
                <span className="cc-bar-val">{fmtDuration(r.sec)}</span>
              </div>
            )) : <p className="cc-note">{NONE}</p>}
          </section>

          <section>
            <h4>편집 품질</h4>
            <dl className="cc-mini">
              <dt>말 잘림</dt><dd>{s.wordCuts != null ? `${s.wordCuts}곳` : NONE}</dd>
              <dt>컷 판단으로 빠진 문장</dt>
              <dd>{s.linesCut != null ? `${s.linesCut}개${s.lines != null ? ` (분석한 문장 ${s.lines}개 중)` : ''}` : NONE}</dd>
            </dl>
          </section>

          <section>
            <h4>비용</h4>
            <div className="cc-two">
              <div>
                <span>처음 분석</span>
                <b>{s.firstRun ? `약 ${fmtKrw(s.firstRun.krw)}` : NONE}</b>
                {s.firstRun && <small>{s.firstRun.scope} · {s.firstRun.source}</small>}
              </div>
              <div title={s.costLines.join('\n')}>
                <span>이번 실행 (분석 + 목차 + 장면 선택)</span>
                <b className="accent">{s.costKrw != null ? fmtKrw(s.costKrw) : NONE}</b>
                {s.cacheOnly && <small>캐시 재사용으로 0원</small>}
              </div>
            </div>
            {s.costLines.length > 0 && <ul className="cc-cost-lines">{s.costLines.map(l => <li key={l}>{l}</li>)}</ul>}
          </section>

          <section>
            <h4>처리 시간</h4>
            <div className="cc-two">
              <div>
                <span>처음 분석</span>
                <b>{s.firstRun ? sec(s.firstRun.sec) : NONE}</b>
                {s.firstRun && <small>{s.firstRun.scope} · {s.firstRun.source}</small>}
              </div>
              <div>
                <span>이번 실행</span>
                <dl className="cc-mini">
                  {s.times.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{sec(v)}</dd></Fragment>)}
                </dl>
                {s.cacheOnly && <small>분석·목차·장면 선택은 캐시 재사용</small>}
              </div>
            </div>
          </section>
        </div>

        <div className="cc-summary-foot">
          <button className="cc-btn primary big" onClick={onClose}>편집 화면으로 넘어가기</button>
        </div>
      </div>
    </>
  );
}
