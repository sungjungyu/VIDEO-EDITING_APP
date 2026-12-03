// 같은 영상(클립 내용 SHA-1)을 처음 분석했을 때의 실측 기록 (docs/측정기록.md). 요약 카드 "처음 분석" 줄에 쓴다.
// 캐시가 없을 때의 값이라, 캐시로 돈 "이번 실행"과 나란히 보여 준다. 기록이 없는 영상은 null.
const RECORDS = {
  // raw_clips/long_60min_upright.mp4 (회전 사본, 59분 48초): 분석 버튼 → S4 (분석 + 목차 정리), 장면 선택 제외
  c4fa709c9b7caf27585894fa5633146d6f1a5769: { sec: 484.6, krw: 601, source: '12-03 측정 기록', scope: '분석 + 목차' },
};

/** 클립들의 첫 분석 기록. 클립 하나이고 기록이 있을 때만 */
export function firstRunRecord(projectClips) {
  if (!projectClips || projectClips.length !== 1) return null;
  return RECORDS[projectClips[0].sha1] ?? null;
}
