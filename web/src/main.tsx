import { createRoot } from 'react-dom/client';
import { App } from './Root';
import { hideSplash, isNative, startNative } from './native';
import './styles.css';

// In the iOS app, restore saved data from native storage before the first render.
startNative()
  .catch(() => {})
  .finally(() => {
    createRoot(document.getElementById('root')!).render(<App />);
    hideSplash();
  });

// Installable web app + offline launch (website only; the iOS app bundles its files).
if (!isNative && 'serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* the site still works without it */
    });
  });
}
