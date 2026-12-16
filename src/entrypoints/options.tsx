/** The extension's options page: the same All settings view as the reader's sheet */
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import '../ui/styles/tokens.css';
import '../ui/styles/shell.css';
import '../ui/styles/settings.css';
import '../ui/styles/feedback.css';
import { resolveTheme } from '../shared/settings';
import {
  initSettingsStore,
  keymapSignal,
  setActionKeys,
  setKeymap,
  settingsSignal,
  updateSettings,
} from '../storage/settings-store';
import {
  closedSettingGroups,
  loadSettingsUiState,
  setClosedSettingGroups,
} from '../ui/settings/settings-ui-state';
import { SettingsView } from '../ui/settings/SettingsView';

function useSystemDark(): boolean {
  const [dark, setDark] = useState(
    () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches,
  );
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const onChange = (e: MediaQueryListEvent) => setDark(e.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);
  return dark;
}

export function OptionsApp() {
  const settings = settingsSignal.value;
  const dark = useSystemDark();
  const focusGroup = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('group') : null;
  return (
    <div class="nova-options-root" data-nova-theme={resolveTheme(settings.theme, dark, settings.customThemeBg)}>
      <SettingsView
        variant="page"
        settings={settings}
        keymap={keymapSignal.value}
        onChange={updateSettings}
        onSetKeys={setActionKeys}
        onResetKeys={() => setKeymap({})}
        closedGroups={closedSettingGroups.value}
        onClosedGroupsChange={setClosedSettingGroups}
        advanced={false}
        onAdvancedChange={() => undefined}
        focusGroup={focusGroup}
      />
    </div>
  );
}

async function boot() {
  await initSettingsStore();
  loadSettingsUiState();
  const rootEl = document.getElementById('app');
  if (rootEl) render(<OptionsApp />, rootEl);
}

if (typeof document !== 'undefined' && document.getElementById('app')) void boot();
