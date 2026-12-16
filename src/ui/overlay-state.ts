import { signal } from '@preact/signals';

/** The full settings sheet (opened from the simple panel or with its shortcut) */
export const settingsSheetOpen = signal(false);
/** The keyboard shortcuts table (`?`) */
export const keyHelpOpen = signal(false);
