/** The web reader (PWA): start screen, library and the shared ReaderApp */
import { render } from 'preact';
import '../ui/styles/tokens.css';
import '../ui/styles/stages.css';
import '../ui/styles/rsvp.css';
import '../ui/styles/shell.css';
import '../ui/styles/cards.css';
import '../ui/styles/search.css';
import '../ui/styles/settings.css';
import '../ui/styles/feedback.css';
import '../web/app/start.css';
import { setPlatform } from '../platform';
import { createWebPlatform } from '../platform/web';
import { initSettingsStore } from '../storage/settings-store';
import { WebApp } from '../web/app/WebApp';
import { clearShareQuery, parseShareParams } from '../web/share';
import { importV1SettingsOnce } from '../web/v1-import';

function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) return;
  addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => undefined);
  });
}

async function boot() {
  setPlatform(createWebPlatform());
  await importV1SettingsOnce().catch(() => undefined);
  await initSettingsStore();
  const shared = parseShareParams(location.search);
  clearShareQuery();
  const rootEl = document.getElementById('app');
  if (rootEl) render(<WebApp shared={shared} />, rootEl);
  registerServiceWorker();
}

void boot();
