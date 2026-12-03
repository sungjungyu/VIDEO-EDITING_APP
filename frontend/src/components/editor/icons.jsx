// 편집 화면 아이콘 (선 아이콘, currentColor). 캡처의 아이콘 모양을 단순하게 따라 그린 것
const P = {
  media:    <><rect x="3" y="5" width="18" height="14" rx="2" fill="currentColor" stroke="none" /><path d="M10 9.5v5l4.5-2.5z" fill="#1c1c1c" stroke="none" /></>,
  caption:  <><rect x="3" y="5" width="18" height="14" rx="1.5" /><path d="M7 15h10M7 11.5h10" /></>,
  plus:     <path d="M12 5v14M5 12h14" />,
  plusCircle: <><circle cx="12" cy="12" r="10" fill="currentColor" stroke="none" /><path d="M12 7v10M7 12h10" stroke="#fff" strokeWidth="2" /></>,
  cursor:   <path d="M6 4l12 7-5.5 1.5L10 18z" />,
  chevDown: <path d="M7 10l5 5 5-5" />,
  chevUp:   <path d="M7 14l5-5 5 5" />,
  undo:     <path d="M9 7L5 11l4 4M5 11h9a5 5 0 010 10h-2" />,
  redo:     <path d="M15 7l4 4-4 4M19 11h-9a5 5 0 000 10h2" />,
  split:    <path d="M9 5H6v14h3M15 5h3v14h-3M12 3v18" />,
  splitL:   <path d="M8 5H5v14h3M12 5v14M16 9l3 3-3 3" />,
  splitR:   <path d="M16 5h3v14h-3M12 5v14M8 9l-3 3 3 3" />,
  trash:    <path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13" />,
  marker:   <path d="M6 4h12v10l-6 6-6-6z" />,
  freeze:   <path d="M8 5H5v14h3M14 8v8M17 8v8M20 12h1" />,
  wand:     <path d="M4 20L15 9M14 4l1 2 2 1-2 1-1 2-1-2-2-1 2-1zM19 11l.5 1 1 .5-1 .5-.5 1-.5-1-1-.5 1-.5z" />,
  mic:      <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0014 0M12 18v3" /></>,
  link:     <><rect x="2" y="8" width="20" height="8" rx="2" fill="currentColor" stroke="none" opacity=".25" /><path d="M7 12h10M5 10v4M19 10v4" /></>,
  magnet:   <path d="M6 4v8a6 6 0 0012 0V4h-4v8a2 2 0 01-4 0V4z" />,
  chain:    <path d="M9 15l6-6M7 11l-2 2a3 3 0 004 4l2-2M17 13l2-2a3 3 0 00-4-4l-2 2" />,
  preview:  <><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M8 18v2M16 18v2M7 10h4" /></>,
  zoomOut:  <><circle cx="11" cy="11" r="7" /><path d="M8 11h6M16 16l4 4" /></>,
  zoomIn:   <><circle cx="11" cy="11" r="7" /><path d="M8 11h6M11 8v6M16 16l4 4" /></>,
  film:     <><rect x="3" y="5" width="18" height="14" rx="1" /><path d="M7 5v14M17 5v14M3 9h4M3 15h4M17 9h4M17 15h4" /></>,
  play:     <path d="M8 5v14l11-7z" fill="currentColor" stroke="none" />,
  pause:    <path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor" stroke="none" />,
  full:     <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />,
  scan:     <><path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4" /><circle cx="12" cy="12" r="3" /></>,
  list:     <path d="M4 6h16M4 12h16M4 18h16" />,
  subtitle: <><rect x="4" y="5" width="16" height="14" rx="1" /><path d="M8 10h8M8 14h8" /></>,
  lock:     <><rect x="6" y="11" width="12" height="9" rx="1.5" /><path d="M9 11V8a3 3 0 016 0v3" /></>,
  eye:      <><path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12z" /><circle cx="12" cy="12" r="2.5" /></>,
  speaker:  <path d="M4 10h4l5-4v12l-5-4H4zM16 9a4 4 0 010 6M18.5 7a7 7 0 010 10" />,
  more:     <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="3" />,
  text:     <path d="M4 6h9M8.5 6v12M14 10h6M17 10v8" />,
  pencil:   <path d="M4 20h4L19 9l-4-4L4 16zM14 6l4 4" />,
  export:   <path d="M12 15V4M8 8l4-4 4 4M5 13v6h14v-6" />,
  sparkle:  <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.7 1.8 1.8.7-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7z" />,
  back:     <path d="M10 6l-6 6 6 6M4 12h16" />,
};

export default function Icon({ name, size = 20, stroke = 1.6, style, className }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke}
         strokeLinecap="round" strokeLinejoin="round" style={style} className={className} aria-hidden="true">
      {P[name] ?? null}
    </svg>
  );
}
