/**
 * Small form controls shared by the simple panel, All settings and the options page.
 * Active states follow the reader's rule: red outline, slightly reddish text, no fill.
 */
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';

export function Switch(props: { checked: boolean; label: string; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      class="nova-set-switch"
      aria-checked={props.checked}
      aria-label={props.label}
      disabled={props.disabled}
      onClick={() => props.onChange(!props.checked)}
    />
  );
}

function decimals(step: number): number {
  const s = String(step);
  const dot = s.indexOf('.');
  return dot < 0 ? 0 : s.length - dot - 1;
}

export function formatNumber(value: number, step: number, unit?: string): string {
  const text = value.toFixed(decimals(step));
  if (!unit) return text;
  return /^[%×]/.test(unit) ? `${text}${unit}` : `${text} ${unit}`;
}

export function clampToStep(value: number, min: number, max: number, step: number): number {
  const snapped = Math.round((value - min) / step) * step + min;
  return Number(Math.min(max, Math.max(min, snapped)).toFixed(decimals(step) + 2));
}

/** "− 310 wpm +": the number with a small step button either side */
export function Stepper(props: {
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  label: string;
  disabled?: boolean;
  onChange: (v: number) => void;
}) {
  const { value, min, max, step } = props;
  const set = (v: number) => props.onChange(clampToStep(v, min, max, step));
  return (
    <span class="nova-set-stepper">
      <button
        type="button"
        aria-label={`Decrease ${props.label}`}
        disabled={props.disabled || value <= min}
        onClick={() => set(value - step)}
      >
        −
      </button>
      <output aria-live="polite">{formatNumber(value, step, props.unit)}</output>
      <button
        type="button"
        aria-label={`Increase ${props.label}`}
        disabled={props.disabled || value >= max}
        onClick={() => set(value + step)}
      >
        +
      </button>
    </span>
  );
}

export function Slider(props: {
  value: number;
  min: number;
  max: number;
  step: number;
  label: string;
  disabled?: boolean;
  onChange: (v: number) => void;
}) {
  const { value, min, max, step } = props;
  const fill = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <input
      type="range"
      class="nova-set-range"
      min={min}
      max={max}
      step={step}
      value={value}
      aria-label={props.label}
      disabled={props.disabled}
      style={{ '--fill': `${fill}%` }}
      onInput={(e) => props.onChange(clampToStep(Number((e.currentTarget as HTMLInputElement).value), min, max, step))}
    />
  );
}

export interface Option {
  value: string | number;
  label: string;
}

export function Segmented(props: {
  value: string | number;
  options: readonly Option[];
  label: string;
  disabled?: boolean;
  onChange: (v: string | number) => void;
}) {
  return (
    <span class="nova-set-seg" role="radiogroup" aria-label={props.label}>
      {props.options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === props.value}
          disabled={props.disabled}
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </span>
  );
}

/** Several options at once: each button toggles its value in or out of the list */
export function MultiToggle(props: {
  value: readonly (string | number)[];
  options: readonly Option[];
  label: string;
  disabled?: boolean;
  onChange: (v: (string | number)[]) => void;
}) {
  const toggle = (v: string | number) => {
    const on = props.value.includes(v);
    // Keep option order so the stored value is stable
    props.onChange(props.options.map((o) => o.value).filter((x) => (x === v ? !on : props.value.includes(x))));
  };
  return (
    <span class="nova-set-seg nova-set-multi" role="group" aria-label={props.label}>
      {props.options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          aria-pressed={props.value.includes(o.value)}
          disabled={props.disabled}
          onClick={() => toggle(o.value)}
        >
          {o.label}
        </button>
      ))}
    </span>
  );
}

export function Select(props: {
  value: string | number;
  options: readonly Option[];
  label: string;
  disabled?: boolean;
  onChange: (v: string | number) => void;
}) {
  return (
    <select
      class="nova-set-select"
      aria-label={props.label}
      disabled={props.disabled}
      value={String(props.value)}
      onChange={(e) => {
        const raw = (e.currentTarget as HTMLSelectElement).value;
        const match = props.options.find((o) => String(o.value) === raw);
        props.onChange(match ? match.value : raw);
      }}
    >
      {props.options.map((o) => (
        <option key={String(o.value)} value={String(o.value)}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function ColorField(props: {
  value: string | null;
  label: string;
  /** Shown as a "None" choice; picking a colour replaces it */
  noneValue?: string | null;
  disabled?: boolean;
  onChange: (v: string | null) => void;
}) {
  const isNone = props.value === null || props.value === props.noneValue;
  const hasNone = props.noneValue !== undefined;
  return (
    <span class="nova-set-color">
      <input
        type="color"
        aria-label={props.label}
        disabled={props.disabled}
        value={!isNone && props.value ? props.value : '#d9383a'}
        onInput={(e) => props.onChange((e.currentTarget as HTMLInputElement).value)}
      />
      {hasNone && (
        <button
          type="button"
          class="nova-set-chip"
          aria-pressed={isNone}
          disabled={props.disabled}
          onClick={() => props.onChange(props.noneValue ?? null)}
        >
          None
        </button>
      )}
    </span>
  );
}

/** (i) that opens a small popover with a longer explanation (round B, 14B) */
export function InfoButton(props: { text: string; label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span class="nova-set-info-wrap">
      <button
        type="button"
        class="nova-set-info"
        aria-label={props.label}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        onBlur={() => setOpen(false)}
      >
        i
      </button>
      {open && (
        <span class="nova-set-infopop" role="note">
          {props.text}
        </span>
      )}
    </span>
  );
}

export function Kbd(props: { children: ComponentChildren }) {
  return <kbd class="nova-set-kbd">{props.children}</kbd>;
}
