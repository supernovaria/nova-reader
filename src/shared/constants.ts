export const MAX_RECENT_SESSIONS = 30;

export const NON_AUTHOR_WORDS = new Set<string>([
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
  'september', 'october', 'november', 'december',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
  'spring', 'summer', 'fall', 'autumn', 'winter',
  'q1', 'q2', 'q3', 'q4', 'fy', 'cy', 'h1', 'h2',
  'since', 'until', 'before', 'after', 'during', 'around', 'circa', 'about',
  'from', 'through', 'between', 'within', 'over', 'under', 'by', 'in', 'on',
  'at', 'of', 'to', 'for', 'with', 'as', 'or', 'and', 'but', 'not', 'no',
  'the', 'a', 'an', 'this', 'that', 'these', 'those', 'it', 'its', 'they',
  'their', 'we', 'our', 'he', 'she', 'his', 'her', 'you', 'your',
  'updated', 'revised', 'published', 'accessed', 'retrieved', 'copyright',
  'version', 'ver', 'v', 'edition', 'ed', 'release', 'draft', 'dated',
  'figure', 'fig', 'figs', 'table', 'tab', 'tabs', 'section', 'sec', 'secs',
  'chapter', 'ch', 'chap', 'part', 'step', 'equation', 'eq', 'eqs',
  'theorem', 'thm', 'lemma', 'proposition', 'prop', 'definition', 'def',
  'corollary', 'box', 'appendix', 'app', 'listing', 'algorithm', 'alg',
  'example', 'ex', 'item', 'case', 'rule', 'model', 'phase', 'stage',
  'level', 'grade', 'type', 'group', 'class', 'volume', 'vol', 'issue',
  'number', 'num', 'page', 'pages', 'p', 'pp', 'line', 'lines', 'slide',
  'day', 'days', 'week', 'weeks', 'month', 'months', 'year', 'years',
  'age', 'size', 'rank', 'tier', 'round', 'trial', 'experiment', 'exp',
  'study', 'test', 'task', 'prompt', 'sample', 'run', 'epoch', 'layer',
  'head', 'block', 'unit', 'node', 'room', 'floor', 'building', 'route',
  'highway', 'exit', 'gate', 'track', 'platform', 'channel', 'episode',
  'season', 'act', 'scene', 'book', 'verse', 'psalm', 'panel', 'chart',
  'graph', 'map', 'plate', 'note', 'footnote', 'fn', 'ref', 'refs',
  'series', 'set', 'batch', 'cohort', 'wave', 'cycle', 'period', 'era',
]);

export const AUTHOR_PARTICLES = new Set<string>([
  'and', '&', 'et', 'al', 'al.',
  'de', 'del', 'della', 'di', 'da', 'du', 'des', 'la', 'le', 'les',
  'van', 'von', 'der', 'den', 'ter', 'ten', 'te', 'zu', 'zur', 'af', 'av',
  'of', 'the', 'for',
]);

export const COMMON_FUNCTION_WORDS = new Set<string>([
  'a', 'an', 'the',
  'and', 'or', 'but', 'nor', 'so', 'yet', 'for',
  'in', 'on', 'at', 'to', 'of', 'by', 'as', 'up', 'off', 'out', 'per', 'via',
  'from', 'with', 'into', 'onto', 'upon', 'over', 'under', 'near', 'past',
  'about', 'above', 'after', 'along', 'among', 'around', 'before', 'behind',
  'below', 'beside', 'between', 'beyond', 'during', 'except', 'inside',
  'outside', 'since', 'through', 'toward', 'towards', 'until', 'within', 'without',
  'i', 'me', 'my', 'mine', 'we', 'us', 'our', 'ours',
  'you', 'your', 'yours', 'he', 'him', 'his', 'she', 'her', 'hers',
  'it', 'its', 'they', 'them', 'their', 'theirs',
  'this', 'that', 'these', 'those',
  'who', 'whom', 'whose', 'which', 'what', 'where', 'when', 'why', 'how',
  'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'do', 'does', 'did',
  'can', 'could', 'will', 'would', 'shall', 'should', 'may', 'might', 'must',
  'if', 'then', 'else', 'than', 'that', 'though', 'although', 'because',
  'while', 'whereas', 'whether', 'unless',
  'not', 'no', 'yes', 'all', 'any', 'both', 'each', 'few', 'more', 'most',
  'other', 'some', 'such', 'only', 'own', 'same', 'too', 'very', 'just',
  'also', 'even', 'here', 'there', 'now', 'then', 'well', 'much', 'many',
]);

export const SHORT_UNITS = new Set<string>([
  'ms', 's', 'px', 'kg', 'km',
  'Hz', 'kHz', 'MHz', 'GHz',
  'KB', 'MB', 'GB', 'TB',
  '%', 'B', 'M', 'K',
  '°C', '°F',
]);

export const UNIT_PREFIX_LABELS = new Set<string>([
  'fig.', 'figs.', 'eq.', 'eqs.', 'sec.', 'ch.', 'p.', 'pp.', 'vol.', 'no.',
]);

/** chrome.storage keys. v2 wrote the settings to both legacy keys; v3 only reads them once. */
export const STORAGE_KEYS = {
  /** sync: flat settings, without key bindings */
  settings: 'novaSettingsV3',
  /** sync: { v: 1, overrides: Keymap } */
  keymap: 'novaKeymap',
  /** sync, v2 and older: read once for migration, never written */
  legacySettings: ['novaSettings', 'rsvpSettings'],
  /** local: reading statistics; the background worker is the only writer */
  stats: 'novaStats',
  /** local: small UI state (advanced toggle, collapsed groups) */
  uiState: 'novaUiState',
  /** local: { docId, at } — a reader surface opened by "Read from here" starts playing */
  pendingPlay: 'novaPendingPlay',
} as const;

/** Every CSS highlight the reader registers; the overlay clears them all on close */
export const HIGHLIGHT_NAMES = [
  'nova-active-word',
  'nova-active-sentence',
  'nova-user-highlights',
  'nova-search-hit',
  'nova-search-active',
  'nova-peek-target',
  'nova-aside-1',
  'nova-aside-2',
  'nova-aside-3',
] as const;
export type HighlightName = (typeof HIGHLIGHT_NAMES)[number];
