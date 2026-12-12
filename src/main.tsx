import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { captureStartupPairLink } from './utils/pairingLink';
import { setSessionToken } from './services/apiClient';

// Opened from a scanned QR code: take the PC address and code before anything else starts.
// A fresh scan wins over an old saved session (it may be for another PC).
if (captureStartupPairLink()) setSessionToken(null);

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
