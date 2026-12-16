/**
 * The browser's right-click menu on normal pages. Chrome groups several items of one
 * extension under a "Nova Reader" entry, so titles can be short.
 *
 * Chrome menus have no tooltips, so an item that needs something (a selection, a word
 * under the pointer) says so in its title while it is disabled. Selection-only items
 * use the 'selection' context, so Chrome hides them when nothing is selected.
 */
import type { PacedMode } from '../shared/settings';
import type { ReaderMode } from '../shared/types';

export const MENU_READ_PAGE = 'nova-read-page';
export const MENU_READ_SELECTION = 'nova-read-selection';
export const MENU_READ_FROM_HERE = 'nova-read-from-here';
export const MENU_OPEN_AT = 'nova-open-at';
export const MENU_OPEN_SIDEPANEL = 'nova-open-sidepanel';

type MenuContext = 'page' | 'selection';

export interface MenuItemDef {
  id: string;
  title: string;
  contexts: [MenuContext, ...MenuContext[]];
}

export const MENU_ITEMS: readonly MenuItemDef[] = [
  { id: MENU_READ_PAGE, title: 'Read page', contexts: ['page'] },
  { id: MENU_READ_SELECTION, title: 'Read selection', contexts: ['selection'] },
  { id: MENU_READ_FROM_HERE, title: 'Read from here', contexts: ['page', 'selection'] },
  { id: MENU_OPEN_AT, title: 'Open page here', contexts: ['page', 'selection'] },
  { id: MENU_OPEN_SIDEPANEL, title: 'Open in side panel', contexts: ['page', 'selection'] },
];

export interface MenuState {
  hasSelection: boolean;
  hasWord: boolean;
}

/** Title and enabled state of the "from here" items for what was right-clicked */
export function menuUpdates(state: MenuState): { id: string; title: string; enabled: boolean }[] {
  const located = state.hasSelection || state.hasWord;
  return [
    {
      id: MENU_READ_FROM_HERE,
      enabled: located,
      title: state.hasSelection
        ? 'Read from the selection'
        : located
          ? 'Read from here'
          : 'Read from here (right-click a word)',
    },
    {
      id: MENU_OPEN_AT,
      enabled: located,
      title: state.hasSelection
        ? 'Open full page at the selection'
        : located
          ? 'Open full page here'
          : 'Open full page here (right-click a word)',
    },
  ];
}

export interface MenuAction {
  /** Extract only the selection (else the whole page) */
  onlySelection: boolean;
  /** Find this in the extracted page and start there */
  locate?: 'selection' | 'pointer';
  /** Mode to open in, and whether to start playing */
  mode?: ReaderMode;
  play?: boolean;
  forceSurface?: 'sidepanel';
}

export function menuAction(
  menuItemId: string | number,
  hasSelection: boolean,
  lastPacedMode: PacedMode,
): MenuAction | null {
  switch (menuItemId) {
    case MENU_READ_PAGE:
      return { onlySelection: false };
    case MENU_READ_SELECTION:
      return { onlySelection: true };
    case MENU_READ_FROM_HERE:
      return { onlySelection: false, locate: hasSelection ? 'selection' : 'pointer', mode: lastPacedMode, play: true };
    case MENU_OPEN_AT:
      return { onlySelection: false, locate: hasSelection ? 'selection' : 'pointer', mode: 'prose', play: false };
    case MENU_OPEN_SIDEPANEL:
      return { onlySelection: hasSelection, forceSurface: 'sidepanel' };
    default:
      return null;
  }
}
