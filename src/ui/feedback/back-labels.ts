import type { JumpReason } from '../../shared/types';

/** What "Go back" returns from, shown on hover ("Back to before search") */
export const BACK_LABELS: Record<JumpReason, string> = {
  link: 'Back to before link jump',
  outline: 'Back to before outline jump',
  palette: 'Back to before palette jump',
  progress: 'Back to before progress bar jump',
  search: 'Back to before search',
  highlight: 'Back to before highlight jump',
  section: 'Back to before section jump',
};
