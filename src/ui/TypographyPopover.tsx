import { useEffect } from 'preact/hooks';
import type { FontFamilyChoice } from '../shared/settings';
import type { IReaderEngine, ThemeChoice } from '../shared/types';
import { updateSettings } from '../storage/settings-store';

export interface TypographyPopoverProps {
  engine: IReaderEngine;
  open: boolean;
  onClose: () => void;
}

const THEME_OPTIONS: ReadonlyArray<{ id: ThemeChoice; label: string; swatchClass: string }> = [
  { id: 'system', label: 'Auto', swatchClass: 'is-system' },
  { id: 'light', label: 'Paper Light', swatchClass: 'is-light' },
  { id: 'sepia', label: 'Warm Sepia', swatchClass: 'is-sepia' },
  { id: 'dark', label: 'Charcoal Dark', swatchClass: 'is-dark' },
  { id: 'oled', label: 'OLED Black', swatchClass: 'is-oled' },
];

const FONT_OPTIONS: ReadonlyArray<{ id: FontFamilyChoice; label: string; previewStyle: string }> = [
  { id: 'atkinson', label: 'Atkinson Hyperlegible', previewStyle: "'Atkinson Hyperlegible', sans-serif" },
  { id: 'literata', label: 'Literata Serif', previewStyle: "'Literata', Georgia, serif" },
  { id: 'system', label: 'System Sans', previewStyle: 'system-ui, -apple-system, sans-serif' },
  { id: 'mono', label: 'JetBrains Mono', previewStyle: "'JetBrains Mono', monospace" },
];

const MEASURE_OPTIONS: ReadonlyArray<{ ch: number; label: string }> = [
  { ch: 54, label: 'Narrow 54ch' },
  { ch: 65, label: 'Normal 65ch' },
  { ch: 78, label: 'Wide 78ch' },
];

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function TypographyPopover(props: TypographyPopoverProps) {
  const { engine, open, onClose } = props;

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

  if (!open) return null;

  const settings = engine.settings.value;
  const targetRampActive = engine.targetRampActive.value;

  const handleToggleTargetRamp = () => {
    if (!targetRampActive && settings.targetWpm <= 0) {
      updateSettings({ targetWpm: Math.min(1500, settings.wpm + 100) });
    }
    engine.toggleTargetRamp();
  };

  return (
    <>
      <div class="nova-popover-backdrop" onClick={onClose} aria-hidden="true" />
      <section
        class="nova-popover nova-typography-popover"
        role="dialog"
        aria-label="Typography & Appearance Studio"
      >
        <header class="nova-popover-header">
          <h3 class="nova-popover-title">Typography & Appearance</h3>
          <button
            type="button"
            class="nova-popover-close"
            onClick={onClose}
            aria-label="Close typography settings"
          >
            ×
          </button>
        </header>

        <div class="nova-popover-body">
          <div class="nova-studio-group">
            <div class="nova-studio-label">Theme Palette</div>
            <div class="nova-theme-grid" role="radiogroup" aria-label="Theme palette">
              {THEME_OPTIONS.map((opt) => {
                const active = settings.theme === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    class={`nova-theme-chip${active ? ' is-active' : ''}`}
                    onClick={() => updateSettings({ theme: opt.id })}
                  >
                    <span class={`nova-theme-swatch ${opt.swatchClass}`} aria-hidden="true" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div class="nova-studio-group">
            <div class="nova-studio-row-head">
              <label class="nova-studio-label" for="nova-rsvp-size">
                RSVP Word Size
              </label>
              <span class="nova-studio-value">{settings.rsvpFontSize}px</span>
            </div>
            <div class="nova-range-row">
              <button
                type="button"
                class="nova-step-square"
                aria-label="Decrease RSVP word size"
                onClick={() =>
                  updateSettings({ rsvpFontSize: clamp(settings.rsvpFontSize - 2, 24, 110) })
                }
              >
                −
              </button>
              <input
                id="nova-rsvp-size"
                type="range"
                class="nova-range-input"
                min={24}
                max={110}
                step={2}
                value={settings.rsvpFontSize}
                onInput={(e) =>
                  updateSettings({
                    rsvpFontSize: clamp(Number((e.currentTarget as HTMLInputElement).value), 24, 110),
                  })
                }
              />
              <button
                type="button"
                class="nova-step-square"
                aria-label="Increase RSVP word size"
                onClick={() =>
                  updateSettings({ rsvpFontSize: clamp(settings.rsvpFontSize + 2, 24, 110) })
                }
              >
                +
              </button>
            </div>
          </div>

          <div class="nova-studio-group">
            <div class="nova-studio-row-head">
              <label class="nova-studio-label" for="nova-prose-size">
                Prose / Pause Text Size
              </label>
              <span class="nova-studio-value">{settings.proseFontSize}px</span>
            </div>
            <div class="nova-range-row">
              <button
                type="button"
                class="nova-step-square"
                aria-label="Decrease prose text size"
                onClick={() =>
                  updateSettings({ proseFontSize: clamp(settings.proseFontSize - 1, 14, 32) })
                }
              >
                −
              </button>
              <input
                id="nova-prose-size"
                type="range"
                class="nova-range-input"
                min={14}
                max={32}
                step={1}
                value={settings.proseFontSize}
                onInput={(e) =>
                  updateSettings({
                    proseFontSize: clamp(Number((e.currentTarget as HTMLInputElement).value), 14, 32),
                  })
                }
              />
              <button
                type="button"
                class="nova-step-square"
                aria-label="Increase prose text size"
                onClick={() =>
                  updateSettings({ proseFontSize: clamp(settings.proseFontSize + 1, 14, 32) })
                }
              >
                +
              </button>
            </div>
          </div>

          <div class="nova-studio-group">
            <div class="nova-studio-label">Typeface</div>
            <div class="nova-font-grid" role="radiogroup" aria-label="Typeface">
              {FONT_OPTIONS.map((font) => {
                const active = settings.fontFamily === font.id;
                return (
                  <button
                    key={font.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    class={`nova-font-chip${active ? ' is-active' : ''}`}
                    style={{ fontFamily: font.previewStyle }}
                    onClick={() => updateSettings({ fontFamily: font.id })}
                  >
                    {font.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div class="nova-studio-group">
            <div class="nova-studio-label">Line Width (Measure)</div>
            <div class="nova-segmented-row" role="radiogroup" aria-label="Line width">
              {MEASURE_OPTIONS.map((m) => {
                const active = Math.abs(settings.proseMeasureCh - m.ch) < 2.5;
                return (
                  <button
                    key={m.ch}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    class={`nova-seg-chip${active ? ' is-active' : ''}`}
                    onClick={() => updateSettings({ proseMeasureCh: m.ch })}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div class="nova-studio-group">
            <div class="nova-studio-row-head">
              <label class="nova-studio-label" for="nova-line-height">
                Line Height
              </label>
              <span class="nova-studio-value">{settings.proseLineHeight.toFixed(2)}</span>
            </div>
            <div class="nova-range-row">
              <input
                id="nova-line-height"
                type="range"
                class="nova-range-input"
                min={1.4}
                max={2.0}
                step={0.04}
                value={settings.proseLineHeight}
                onInput={(e) =>
                  updateSettings({
                    proseLineHeight: clamp(
                      Number((e.currentTarget as HTMLInputElement).value),
                      1.4,
                      2.0,
                    ),
                  })
                }
              />
            </div>
          </div>

          <div class="nova-studio-group">
            <div class="nova-studio-label">Reading Aids & Pacing</div>

            <label class="nova-switch-row">
              <span>Bionic Fixation Stems</span>
              <input
                type="checkbox"
                checked={settings.bionicMode}
                onChange={(e) =>
                  updateSettings({ bionicMode: (e.currentTarget as HTMLInputElement).checked })
                }
              />
            </label>

            {settings.bionicMode && (
              <div class="nova-sub-control">
                <div class="nova-studio-row-head">
                  <label class="nova-studio-sublabel" for="nova-bionic-strength">
                    Bold Share of Each Word
                  </label>
                  <span class="nova-studio-value">{Math.round(settings.bionicStrength)}%</span>
                </div>
                <input
                  id="nova-bionic-strength"
                  type="range"
                  class="nova-range-input"
                  min={20}
                  max={70}
                  step={5}
                  value={settings.bionicStrength}
                  onInput={(e) =>
                    updateSettings({
                      bionicStrength: clamp(
                        Number((e.currentTarget as HTMLInputElement).value),
                        20,
                        70,
                      ),
                    })
                  }
                />
              </div>
            )}

            <label class="nova-switch-row">
              <span>Spotlight Active Paragraph</span>
              <input
                type="checkbox"
                checked={settings.spotlightDimming}
                onChange={(e) =>
                  updateSettings({
                    spotlightDimming: (e.currentTarget as HTMLInputElement).checked,
                  })
                }
              />
            </label>

            <label class="nova-switch-row">
              <span>Sentence Wash Highlight</span>
              <input
                type="checkbox"
                checked={settings.showSentenceHighlight}
                onChange={(e) =>
                  updateSettings({
                    showSentenceHighlight: (e.currentTarget as HTMLInputElement).checked,
                  })
                }
              />
            </label>

            <label class="nova-switch-row">
              <span>Adaptive Complexity Pacing</span>
              <input
                type="checkbox"
                checked={settings.adaptivePacing}
                onChange={(e) =>
                  updateSettings({
                    adaptivePacing: (e.currentTarget as HTMLInputElement).checked,
                  })
                }
              />
            </label>

            {settings.adaptivePacing && (
              <div class="nova-sub-control">
                <div class="nova-studio-row-head">
                  <label class="nova-studio-sublabel" for="nova-adaptive-strength">
                    Adaptive Strength
                  </label>
                  <span class="nova-studio-value">{settings.adaptivePacingStrength.toFixed(1)}×</span>
                </div>
                <input
                  id="nova-adaptive-strength"
                  type="range"
                  class="nova-range-input"
                  min={0}
                  max={2}
                  step={0.1}
                  value={settings.adaptivePacingStrength}
                  onInput={(e) =>
                    updateSettings({
                      adaptivePacingStrength: clamp(
                        Number((e.currentTarget as HTMLInputElement).value),
                        0,
                        2,
                      ),
                    })
                  }
                />
              </div>
            )}

            <label class="nova-switch-row">
              <span>Target Speed Ramp (W)</span>
              <input
                type="checkbox"
                checked={targetRampActive}
                onChange={handleToggleTargetRamp}
              />
            </label>

            <div class="nova-ramp-inputs">
              <label class="nova-inline-field">
                <span>Target WPM</span>
                <input
                  type="number"
                  min={0}
                  max={1500}
                  step={10}
                  value={settings.targetWpm}
                  onInput={(e) => {
                    const val = clamp(
                      Math.round(Number((e.currentTarget as HTMLInputElement).value) || 0),
                      0,
                      1500,
                    );
                    updateSettings({ targetWpm: val });
                  }}
                />
              </label>

              <label class="nova-inline-field">
                <span>Ramp (min)</span>
                <input
                  type="number"
                  min={0.5}
                  max={60}
                  step={0.5}
                  value={settings.targetWpmRampMinutes}
                  onInput={(e) => {
                    const raw = Number((e.currentTarget as HTMLInputElement).value);
                    if (Number.isFinite(raw)) {
                      updateSettings({ targetWpmRampMinutes: clamp(raw, 0.5, 60) });
                    }
                  }}
                />
              </label>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
