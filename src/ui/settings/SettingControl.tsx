/**
 * One setting rendered from its descriptor: label, description, (i), control and a
 * reset button that shows only while the value differs from the default.
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { SettingDescriptor } from '../../shared/setting-descriptors';
import type { NovaSettings } from '../../shared/settings';
import { ColorField, InfoButton, MultiToggle, Segmented, Select, Slider, Stepper, Switch } from './controls';

export type SettingsPatcher = (patch: Partial<NovaSettings>) => void;

export function isChanged(d: SettingDescriptor, settings: NovaSettings): boolean {
  return (settings as unknown as Record<string, unknown>)[d.key] !== d.default;
}

function useVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    if (typeof speechSynthesis === 'undefined') return;
    const load = () => setVoices(speechSynthesis.getVoices());
    load();
    speechSynthesis.addEventListener?.('voiceschanged', load);
    return () => speechSynthesis.removeEventListener?.('voiceschanged', load);
  }, []);
  return voices;
}

function VoiceSelect(props: { value: string | null; disabled?: boolean; onChange: (v: string | null) => void }) {
  const voices = useVoices();
  const options = [
    { value: '', label: 'Browser default' },
    ...voices.map((v) => ({ value: v.voiceURI, label: `${v.name} (${v.lang})` })),
  ];
  return (
    <Select
      label="Voice"
      value={props.value ?? ''}
      options={options}
      disabled={props.disabled}
      onChange={(v) => props.onChange(v === '' ? null : String(v))}
    />
  );
}

/** The control alone */
export function SettingInput(props: {
  descriptor: SettingDescriptor;
  settings: NovaSettings;
  onChange: SettingsPatcher;
  disabled?: boolean;
}) {
  const { descriptor: d, settings, onChange, disabled } = props;
  const value = (settings as unknown as Record<string, unknown>)[d.key];
  const set = (v: unknown) => onChange({ [d.key]: v } as Partial<NovaSettings>);
  const c = d.control;
  switch (c.type) {
    case 'toggle':
      return <Switch checked={Boolean(value)} label={d.label} disabled={disabled} onChange={set} />;
    case 'slider':
      return (
        <span class="nova-set-slider">
          <Slider value={Number(value)} min={c.min} max={c.max} step={c.step} label={d.label} disabled={disabled} onChange={set} />
          <Stepper value={Number(value)} min={c.min} max={c.max} step={c.step} unit={c.unit} label={d.label} disabled={disabled} onChange={set} />
        </span>
      );
    case 'number':
      return <Stepper value={Number(value)} min={c.min} max={c.max} step={c.step} unit={c.unit} label={d.label} disabled={disabled} onChange={set} />;
    case 'segmented':
      return <Segmented value={value as string | number} options={c.options} label={d.label} disabled={disabled} onChange={set} />;
    case 'multi':
      return (
        <MultiToggle
          value={Array.isArray(value) ? (value as (string | number)[]) : []}
          options={c.options}
          label={d.label}
          disabled={disabled}
          onChange={set}
        />
      );
    case 'select':
      return <Select value={value as string | number} options={c.options} label={d.label} disabled={disabled} onChange={set} />;
    case 'color':
      return (
        <ColorField
          value={(value as string | null) ?? null}
          label={d.label}
          noneValue={c.noneValue ?? (c.nullable ? null : undefined)}
          disabled={disabled}
          onChange={set}
        />
      );
    case 'voice':
      return <VoiceSelect value={(value as string | null) ?? null} disabled={disabled} onChange={set} />;
    case 'hidden':
      return null;
  }
}

/** Wraps the first case-insensitive occurrence of each query word in <mark> */
export function Highlighted(props: { text: string; query: string }) {
  const { text } = props;
  const words = props.query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return <>{text}</>;
  const lower = text.toLowerCase();
  const ranges: [number, number][] = [];
  for (const w of words) {
    const i = lower.indexOf(w);
    if (i >= 0) ranges.push([i, i + w.length]);
  }
  if (ranges.length === 0) return <>{text}</>;
  ranges.sort((a, b) => a[0] - b[0]);
  const out: ComponentChildren[] = [];
  let at = 0;
  for (const [s, e] of ranges) {
    if (s < at) continue;
    if (s > at) out.push(text.slice(at, s));
    out.push(<mark class="nova-set-hit">{text.slice(s, e)}</mark>);
    at = e;
  }
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

export function SettingRow(props: {
  descriptor: SettingDescriptor;
  settings: NovaSettings;
  onChange: SettingsPatcher;
  query?: string;
  /** The (i) is shown once per explanation; later rows sharing it leave it out */
  hideInfo?: boolean;
  /** Extra control after the input, e.g. a "Try" button */
  extra?: ComponentChildren;
}) {
  const { descriptor: d, settings, onChange } = props;
  const query = props.query ?? '';
  const enabled = d.enabledWhen ? d.enabledWhen(settings) : true;
  const changed = isChanged(d, settings);
  return (
    <div
      class={`nova-set-row${d.enabledWhen ? ' is-sub' : ''}${enabled ? '' : ' is-disabled'}`}
      data-setting={d.key}
    >
      <div class="nova-set-row-text">
        <label>
          <Highlighted text={d.label} query={query} />
          {d.info && !props.hideInfo && <InfoButton text={d.info} label={`About ${d.label.toLowerCase()}`} />}
        </label>
        {d.description && (
          <p>
            <Highlighted text={d.description} query={query} />
          </p>
        )}
      </div>
      <div class="nova-set-row-ctl">
        <SettingInput descriptor={d} settings={settings} onChange={onChange} disabled={!enabled} />
        {props.extra}
      </div>
      <button
        type="button"
        class={`nova-set-reset${changed ? ' is-shown' : ''}`}
        title="Reset to default"
        aria-label={`Reset ${d.label}`}
        tabIndex={changed ? 0 : -1}
        onClick={() => onChange({ [d.key]: d.default } as Partial<NovaSettings>)}
      >
        ↺
      </button>
    </div>
  );
}
