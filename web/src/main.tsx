import { createRoot } from 'react-dom/client';
import { App } from './Root';
import './styles.css';

createRoot(document.getElementById('root')!).render(<App />);

// Installable app + offline launch (production builds only; the dev server doesn't need it).
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* the site still works without it */
    });
  });
}
