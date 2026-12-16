/**
 * The reader's settings button opens this: the simple panel (round B, 13B), or All
 * settings straight away when "Always open" is on. The name is kept for ReaderApp.
 */
import { useEffect } from 'preact/hooks';
import type { IReaderEngine } from '../shared/types';
import { settingsSignal, updateSettings } from '../storage/settings-store';
import { SimplePanel } from './settings/SimplePanel';
import { advancedSettings, loadSettingsUiState, openAllSettings, setAdvancedSettings } from './settings/settings-ui-state';

export interface TypographyPopoverProps {
  engine: IReaderEngine;
  open: boolean;
  onClose: () => void;
}

export function TypographyPopover(props: TypographyPopoverProps) {
  const { engine, open, onClose } = props;
  useEffect(() => loadSettingsUiState(), []);

  const showAll = open && advancedSettings.value;
  useEffect(() => {
    if (!showAll) return;
    onClose();
    openAllSettings();
  }, [showAll, onClose]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  if (!open || showAll) return null;

  return (
    <>
      <div class="nova-popover-backdrop" onClick={onClose} aria-hidden="true" />
      <section class="nova-popover nova-simple-popover" role="dialog" aria-label="Reading settings">
        <header class="nova-simple-head">
          <h3>Reading</h3>
          <button type="button" class="nova-set-close" onClick={onClose} aria-label="Close settings">
            ×
          </button>
        </header>
        <SimplePanel
          settings={settingsSignal.value}
          onChange={updateSettings}
          mode={engine.mode.value}
          advanced={advancedSettings.value}
          onAdvancedChange={setAdvancedSettings}
          onOpenAll={() => {
            onClose();
            openAllSettings();
          }}
        />
      </section>
    </>
  );
}
