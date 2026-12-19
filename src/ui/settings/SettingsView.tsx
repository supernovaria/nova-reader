/**
 * All settings (round B, 14B): search at the top, a group list on the left, collapsible
 * groups on the right. Everything is generated from SETTING_DESCRIPTORS, plus the
 * keyboard editor and the reading statistics. Used by the in-reader sheet and the
 * options page.
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ACTIONS, type ActionId } from '../../shared/actions';
import type { Keymap } from '../../shared/keymap';
import { platform } from '../../platform';
import {
  SETTING_DESCRIPTORS,
  SETTING_GROUPS,
  searchSettings,
  settingShownOn,
  type PlatformKind,
  type SettingDescriptor,
} from '../../shared/setting-descriptors';
import type { NovaSettings } from '../../shared/settings';
import { StatsView } from '../feedback/StatsView';
import { readViewport } from '../phone/phone-layout';
import { Switch } from './controls';
import { actionMatches, KeymapEditor } from './KeymapEditor';
import { SettingRow, type SettingsPatcher } from './SettingControl';

export const KEYBOARD_GROUP = 'keyboard';

/** The settings this build shows (extension-only ones are left out on the web) */
export function visibleSettings(kind: PlatformKind): SettingDescriptor[] {
  return SETTING_DESCRIPTORS.filter((d) => settingShownOn(d, kind));
}

export interface ViewGroup {
  id: string;
  label: string;
  items: SettingDescriptor[];
}

/** Groups in display order with the settings that match the query */
export function groupSettings(query: string, kind: PlatformKind = 'extension'): ViewGroup[] {
  const matches = new Set(searchSettings(query, kind).map((d) => d.key));
  const visible = visibleSettings(kind);
  return SETTING_GROUPS.map((g) => ({
    id: g.id,
    label: g.label,
    items: visible.filter((d) => d.group === g.id && matches.has(d.key)),
  }));
}

export interface SettingsViewProps {
  settings: NovaSettings;
  keymap: Keymap;
  onChange: SettingsPatcher;
  onSetKeys: (id: ActionId, keys: string[] | null) => void;
  onResetKeys: () => void;
  variant: 'sheet' | 'page';
  closedGroups: readonly string[];
  onClosedGroupsChange: (groups: readonly string[]) => void;
  advanced: boolean;
  onAdvancedChange: (on: boolean) => void;
  onClose?: () => void;
  /** Scroll to this group when shown */
  focusGroup?: string | null;
  /** Extra controls shown in a setting's row, by setting key (e.g. a "Try" button) */
  rowExtras?: Partial<Record<keyof NovaSettings, ComponentChildren>>;
}

export function SettingsView(props: SettingsViewProps) {
  const { settings, onChange } = props;
  const [query, setQuery] = useState('');
  const [activeNav, setActiveNav] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const q = query.trim();
  const kind = platform().kind;
  const visible = useMemo(() => visibleSettings(kind), [kind]);
  const groups = useMemo(() => groupSettings(q, kind), [q, kind]);
  const keyMatches = q ? ACTIONS.filter((a) => actionMatches(a, props.keymap, q)).length : ACTIONS.length;
  const keyboardMatches = keyMatches > 0;
  const shownSettings = groups.reduce((n, g) => n + g.items.length, 0);
  const closed = new Set(props.closedGroups);

  const scrollToGroup = (id: string, collapseOthers = false) => {
    if (collapseOthers) {
      // Choosing a group from the sidebar shows that group alone; the rest fold away
      const others = [...SETTING_GROUPS.map((g) => g.id), KEYBOARD_GROUP].filter((g) => g !== id);
      props.onClosedGroupsChange(others);
    } else if (closed.has(id)) {
      props.onClosedGroupsChange(props.closedGroups.filter((g) => g !== id));
    }
    setActiveNav(id);
    requestAnimationFrame(() => {
      const body = bodyRef.current;
      const el = body?.querySelector<HTMLElement>(`[data-group="${id}"]`);
      if (body && el) body.scrollTop = el.offsetTop - body.offsetTop;
    });
  };

  useEffect(() => {
    if (props.focusGroup) scrollToGroup(props.focusGroup);
    // Touch-only screens: focusing the search would pop up the on-screen keyboard
    else if (!readViewport().touchOnly) searchRef.current?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.focusGroup]);

  const toggleGroup = (id: string) => {
    props.onClosedGroupsChange(closed.has(id) ? props.closedGroups.filter((g) => g !== id) : [...props.closedGroups, id]);
  };

  const groupHead = (id: string, label: string, count: string) => {
    const isClosed = !q && closed.has(id);
    return (
      <button
        type="button"
        class="nova-set-group-head"
        aria-expanded={!isClosed}
        onClick={() => toggleGroup(id)}
      >
        {label}
        <span>{count}</span>
      </button>
    );
  };

  return (
    <div class={`nova-allset nova-allset--${props.variant}`}>
      <div class="nova-allset-top">
        <h2>{props.variant === 'page' ? 'Nova Reader settings' : 'All settings'}</h2>
        <div class="nova-allset-search">
          <input
            ref={searchRef}
            type="search"
            class="nova-set-input"
            placeholder="Search settings"
            aria-label="Search settings"
            value={query}
            onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)}
          />
          <span class="nova-allset-count" role="status">
            {q
              ? `${shownSettings} ${shownSettings === 1 ? 'setting' : 'settings'}${keyMatches ? ` · ${keyMatches} ${keyMatches === 1 ? 'shortcut' : 'shortcuts'}` : ''}`
              : `${visible.length} settings`}
          </span>
        </div>
        {props.variant === 'sheet' && (
          <span class="nova-simple-adv" title="Open these instead of the short list from the settings button">
            <span>Always open</span>
            <Switch checked={props.advanced} label="Always open all settings" onChange={props.onAdvancedChange} />
          </span>
        )}
        {props.onClose && (
          <button type="button" class="nova-set-close" aria-label="Close settings" onClick={props.onClose}>
            ×
          </button>
        )}
      </div>
      <div class="nova-allset-main">
        <nav class="nova-allset-nav" aria-label="Setting groups">
          {groups.map((g) => (
            <button
              key={g.id}
              type="button"
              class={activeNav === g.id ? 'is-active' : ''}
              disabled={g.items.length === 0}
              onClick={() => scrollToGroup(g.id, !q)}
            >
              {g.label}
              <span>{q ? g.items.length : ''}</span>
            </button>
          ))}
          <button
            type="button"
            class={activeNav === KEYBOARD_GROUP ? 'is-active' : ''}
            disabled={keyMatches === 0}
            onClick={() => scrollToGroup(KEYBOARD_GROUP, !q)}
          >
            Keyboard
            <span>{q ? keyMatches : ''}</span>
          </button>
        </nav>
        <div class="nova-allset-body" ref={bodyRef}>
          {groups.map((g) => {
            if (g.items.length === 0) return null;
            const isClosed = !q && closed.has(g.id);
            let lastInfo: string | undefined;
            return (
              <section key={g.id} class={`nova-set-group${isClosed ? ' is-closed' : ''}`} data-group={g.id}>
                {groupHead(g.id, g.label, q ? `${g.items.length} of ${visible.filter((d) => d.group === g.id).length}` : String(g.items.length))}
                {!isClosed && (
                  <div>
                    {g.items.map((d) => {
                      const hideInfo = Boolean(d.info) && d.info === lastInfo;
                      if (d.info) lastInfo = d.info;
                      return <SettingRow key={d.key} descriptor={d} settings={settings} onChange={onChange} query={q} hideInfo={hideInfo} extra={props.rowExtras?.[d.key]} />;
                    })}
                  </div>
                )}
              </section>
            );
          })}
          {keyboardMatches && (
            <section
              class={`nova-set-group${!q && closed.has(KEYBOARD_GROUP) ? ' is-closed' : ''}`}
              data-group={KEYBOARD_GROUP}
            >
              {groupHead(KEYBOARD_GROUP, 'Keyboard', '')}
              {(q || !closed.has(KEYBOARD_GROUP)) && (
                <KeymapEditor keymap={props.keymap} onSetKeys={props.onSetKeys} onResetAll={props.onResetKeys} query={q} />
              )}
            </section>
          )}
          {q && shownSettings === 0 && keyMatches === 0 && <div class="nova-set-empty">No setting matches “{q}”.</div>}
          <div class="nova-allset-stats">
            <StatsView />
          </div>
        </div>
      </div>
    </div>
  );
}
