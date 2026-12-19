/**
 * The simple settings panel (round B, 13B with 13A's switches): the handful of things
 * people change while reading. Everything else is in All settings.
 */
import { descriptorFor } from '../../shared/setting-descriptors';
import { FONT_CHOICES, FONT_STACK_MAP, type NovaSettings } from '../../shared/settings';
import type { ReaderMode, ThemeChoice } from '../../shared/types';
import { Select, Slider, Stepper, Switch } from './controls';
import type { SettingsPatcher } from './SettingControl';

export const THEMES: readonly { id: ThemeChoice; label: string }[] = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'sepia', label: 'Sepia' },
  { id: 'dark', label: 'Dark' },
  { id: 'oled', label: 'Black' },
];

const MODES = [
  { value: 'rsvp', label: 'RSVP' },
  { value: 'guided', label: 'Guided' },
  { value: 'split', label: 'Split' },
  { value: 'prose', label: 'Reader' },
] as const;

function range(key: keyof NovaSettings): { min: number; max: number; step: number } {
  const c = descriptorFor(key)?.control;
  if (c && (c.type === 'slider' || c.type === 'number')) return { min: c.min, max: c.max, step: c.step };
  return { min: 0, max: 100, step: 1 };
}

/** True when all three back-matter kinds are collapsed */
export function backMatterHidden(s: NovaSettings): boolean {
  return s.collapseReferences && s.collapseAppendix && s.collapseComments;
}

function NumberBlock(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  /** Step of the − / + buttons, when it differs from the slider's */
  buttonStep?: number;
  unit: string;
  onChange: (v: number) => void;
}) {
  return (
    <div class="nova-simple-block">
      <div class="nova-simple-lab">
        <span>{props.label}</span>
        <Stepper
          value={props.value}
          min={props.min}
          max={props.max}
          step={props.buttonStep ?? props.step}
          unit={props.unit}
          label={props.label.toLowerCase()}
          onChange={props.onChange}
        />
      </div>
      <Slider value={props.value} min={props.min} max={props.max} step={props.step} label={props.label} onChange={props.onChange} />
    </div>
  );
}

export interface SimplePanelProps {
  settings: NovaSettings;
  onChange: SettingsPatcher;
  /** In RSVP the size row sets the word size instead of the text size */
  mode?: ReaderMode;
  advanced: boolean;
  onAdvancedChange: (on: boolean) => void;
  onOpenAll: () => void;
}

export function SimplePanel(props: SimplePanelProps) {
  const { settings: s, onChange } = props;
  const rsvpSize = props.mode === 'rsvp';
  const wpm = range('wpm');
  const size = range(rsvpSize ? 'rsvpFontSize' : 'proseFontSize');
  const width = range('proseMeasureCh');

  return (
    <div class="nova-simple">
      <NumberBlock
        label="Speed"
        value={s.wpm}
        {...wpm}
        buttonStep={Math.max(wpm.step, s.wpmStep)}
        unit="wpm"
        onChange={(v) => onChange({ wpm: v })}
      />
      <NumberBlock
        label={rsvpSize ? 'Word size' : 'Text size'}
        value={rsvpSize ? s.rsvpFontSize : s.proseFontSize}
        {...size}
        unit="px"
        onChange={(v) => onChange(rsvpSize ? { rsvpFontSize: v } : { proseFontSize: v })}
      />
      <NumberBlock label="Width" value={s.proseMeasureCh} {...width} unit="ch" onChange={(v) => onChange({ proseMeasureCh: v })} />

      <div class="nova-simple-block">
        <div class="nova-simple-lab">
          <span>Font</span>
        </div>
        <div class="nova-simple-fonts" role="radiogroup" aria-label="Font">
          {FONT_CHOICES.map((f) => (
            <button
              key={f.id}
              type="button"
              role="radio"
              aria-checked={s.fontFamily === f.id}
              style={{ fontFamily: FONT_STACK_MAP[f.id] }}
              onClick={() => onChange({ fontFamily: f.id })}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div class="nova-simple-block">
        <div class="nova-simple-inline">
          <span>Theme</span>
          <span class="nova-simple-swatches" role="radiogroup" aria-label="Theme">
            {THEMES.map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                class="nova-simple-swatch"
                data-t={t.id}
                title={t.label}
                aria-label={t.label}
                aria-checked={s.theme === t.id}
                onClick={() => onChange({ theme: t.id })}
              />
            ))}
          </span>
        </div>
        <div class="nova-simple-inline">
          <span>Default mode</span>
          <Select
            label="Default mode"
            value={s.defaultMode}
            options={MODES}
            onChange={(v) => onChange({ defaultMode: v as ReaderMode })}
          />
        </div>
        <div class="nova-simple-inline">
          <span>Dim asides</span>
          <Switch checked={s.dimAsides} label="Dim asides" onChange={(v) => onChange({ dimAsides: v })} />
        </div>
      </div>

      <div class="nova-simple-block">
        <div class="nova-simple-inline">
          <span>Hide citations</span>
          <Switch checked={s.skipCitations} label="Hide citations" onChange={(v) => onChange({ skipCitations: v })} />
        </div>
        <div class="nova-simple-inline">
          <span>Hide references, appendix, comments</span>
          <Switch
            checked={backMatterHidden(s)}
            label="Hide references, appendix and comments"
            onChange={(v) => onChange({ collapseReferences: v, collapseAppendix: v, collapseComments: v })}
          />
        </div>
      </div>

      <div class="nova-simple-foot">
        <button type="button" class="nova-set-link" onClick={props.onOpenAll}>
          All settings
        </button>
        <span class="nova-simple-adv">
          <span>Always open these</span>
          <Switch
            checked={props.advanced}
            label="Always open all settings"
            onChange={(on) => {
              props.onAdvancedChange(on);
              if (on) props.onOpenAll();
            }}
          />
        </span>
      </div>
    </div>
  );
}
