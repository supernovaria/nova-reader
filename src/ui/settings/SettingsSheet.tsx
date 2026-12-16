/**
 * All settings as a centred sheet inside the reader (round B, 14B): the article stays
 * behind it, dimmed, so changes show as they are made and nothing is lost on close.
 */
import { useEffect } from 'preact/hooks';
import type { IReaderEngine } from '../../shared/types';
import { keymapSignal, setActionKeys, setKeymap, settingsSignal, updateSettings } from '../../storage/settings-store';
import { settingsSheetOpen } from '../overlay-state';
import {
  advancedSettings,
  closedSettingGroups,
  loadSettingsUiState,
  setAdvancedSettings,
  setClosedSettingGroups,
  settingsFocusGroup,
} from './settings-ui-state';
import { SettingsView } from './SettingsView';

export interface SettingsSheetProps {
  engine: IReaderEngine;
}

export function SettingsSheet(_props: SettingsSheetProps) {
  useEffect(() => loadSettingsUiState(), []);
  const open = settingsSheetOpen.value;
  // Consumed once per opening
  useEffect(() => {
    if (!open) settingsFocusGroup.value = null;
  }, [open]);
  if (!open) return null;

  const close = () => {
    settingsSheetOpen.value = false;
  };

  return (
    <div class="nova-allset-layer">
      <div class="nova-allset-backdrop" aria-hidden="true" onClick={close} />
      <div class="nova-allset-sheet" role="dialog" aria-modal="true" aria-label="All settings">
        <SettingsView
          variant="sheet"
          settings={settingsSignal.value}
          keymap={keymapSignal.value}
          onChange={updateSettings}
          onSetKeys={setActionKeys}
          onResetKeys={() => setKeymap({})}
          closedGroups={closedSettingGroups.value}
          onClosedGroupsChange={setClosedSettingGroups}
          advanced={advancedSettings.value}
          onAdvancedChange={setAdvancedSettings}
          onClose={close}
          focusGroup={settingsFocusGroup.value}
        />
      </div>
    </div>
  );
}
