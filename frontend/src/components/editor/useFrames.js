import { useEffect, useState } from 'react';

// 썸네일 띠: 서버에 썸네일 기능이 없어서, 브라우저가 영상(미리보기 proxy·렌더 결과)을 숨은 <video>로 열어
// 정한 시각들로 옮기며 canvas에 그린다. 같은 주소(Vite가 /api를 서버로 넘김)라 canvas가 막히지 않는다.
const cache = new Map();   // `${src}@${t}` → dataURL (화면을 오가도 다시 그리지 않게)
const RETRY_MS = 4000;     // proxy가 아직 만들어지는 중이면 잠시 뒤 다시

function grab(src, times, height, onFrame, isStopped, attempt) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.src = attempt ? `${src}${src.includes('?') ? '&' : '?'}try=${attempt}` : src;   // 다시 시도할 때 404 캐시를 피한다
    const canvas = document.createElement('canvas');
    let i = 0;
    const next = () => {
      if (isStopped()) { v.removeAttribute('src'); v.load(); resolve(); return; }
      while (i < times.length && cache.has(`${src}@${times[i]}`)) i++;
      if (i >= times.length) { v.removeAttribute('src'); v.load(); resolve(); return; }
      v.currentTime = Math.min(times[i], Math.max(0, (v.duration || times[i]) - 0.05));
    };
    v.addEventListener('loadedmetadata', () => {
      canvas.height = height;
      canvas.width = Math.round(height * (v.videoWidth / v.videoHeight || 16 / 9));
      next();
    });
    v.addEventListener('seeked', () => {
      try {
        canvas.getContext('2d').drawImage(v, 0, 0, canvas.width, canvas.height);
        const url = canvas.toDataURL('image/jpeg', 0.7);
        cache.set(`${src}@${times[i]}`, url);
        onFrame(times[i], url);
      } catch { /* 그리지 못한 칸은 비워 둔다 */ }
      i++;
      next();
    });
    v.addEventListener('error', () => reject(new Error('video')));
  });
}

/** src 영상의 times(초) 프레임 → { [t]: dataURL }. src가 없거나 times가 비면 빈 객체 */
export default function useFrames(src, times, height = 60) {
  const key = times.map(t => t.toFixed(2)).join(',');
  const [frames, setFrames] = useState({});

  useEffect(() => {
    if (!src || times.length === 0) { setFrames({}); return; }
    const initial = {};
    times.forEach(t => { const u = cache.get(`${src}@${t}`); if (u) initial[t] = u; });
    setFrames(initial);
    let stopped = false, timer;
    const run = (attempt) => grab(src, times, height, (t, url) => !stopped && setFrames(f => ({ ...f, [t]: url })),
      () => stopped, attempt)
      .catch(() => { if (!stopped) timer = setTimeout(() => run(attempt + 1), RETRY_MS); });
    run(0);
    return () => { stopped = true; clearTimeout(timer); };
  }, [src, key, height]);

  return frames;
}
