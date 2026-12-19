import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ApplyPage } from './apply/ApplyPage';
import './apply/apply.css';

// The application page (/apply/<country>): React and this folder, nothing from the staff app and no third-party script until the review step (Turnstile).
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ApplyPage />
  </StrictMode>,
);
