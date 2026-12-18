import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../styles/fonts.css';
import '../../styles/tokens.css';
import { DigitalIdPage } from './DigitalIdPage';
import './public.css';

// The staff app (router, queries, strings, auth) is not part of this page: it loads React, this folder and the QR library, nothing else.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DigitalIdPage />
  </StrictMode>,
);
