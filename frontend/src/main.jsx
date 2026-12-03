import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/global.css';
import { ProjectProvider } from './state/ProjectContext.jsx';
import { openProjectFromUrl } from './api/index.js';
import App from './App.jsx';

// ?project=<id>: 그 서버 프로젝트를 이 브라우저에서 연다 (시연용, 12-04). 화면 상태를 먼저 저장한 뒤 그린다
openProjectFromUrl()
  .then((r) => { if (typeof r === 'string') sessionStorage.setItem('vibecut_open_notice', r); })
  .catch(() => {})
  .finally(() => {
    createRoot(document.getElementById('root')).render(
      <StrictMode>
        <ProjectProvider>
          <App />
        </ProjectProvider>
      </StrictMode>
    );
  });
