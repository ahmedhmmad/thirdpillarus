import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ApplyPage } from './apply/ApplyPage';
import { isUploadPath, UploadPage } from './apply/UploadPage';
import { isStopPath, StopEmailsPage } from './apply/StopEmailsPage';
import './apply/apply.css';

// The application page (/apply/<country>), the page for missing documents (/apply/u) and the unsubscribe page (/apply/e): React and this folder, nothing from the staff app and no third-party script until the review step (Turnstile).
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isUploadPath(location.pathname, location.search) ? <UploadPage /> : isStopPath(location.pathname, location.search) ? <StopEmailsPage /> : <ApplyPage />}
  </StrictMode>,
);
