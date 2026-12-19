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
import { clearShareQuery, parseShareParams, takeContinuePlace } from '../web/share';
import { importV1SettingsOnce } from '../web/v1-import';

/** Hashed ingest worker path (`app/ingest.worker-<hash>.js`), defined by scripts/build.mjs */
declare const __NOVA_WEB_WORKER__: string | undefined;
const WORKER_PATH = typeof __NOVA_WEB_WORKER__ === 'string' ? __NOVA_WEB_WORKER__ : undefined;

function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) return;
  addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => undefined);
  });
}

async function boot() {
  setPlatform(createWebPlatform({ workerPath: WORKER_PATH }));
  await importV1SettingsOnce().catch(() => undefined);
  await initSettingsStore();
  const shared = parseShareParams(location.search);
  // "Continue on phone": the place rides in the hash next to the shared ?url=
  const place = takeContinuePlace();
  clearShareQuery();
  const rootEl = document.getElementById('app');
  if (rootEl) render(<WebApp shared={shared} place={shared ? place : null} />, rootEl);
  registerServiceWorker();
}

void boot();
