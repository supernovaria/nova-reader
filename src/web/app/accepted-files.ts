/** The files the web reader opens (kept apart from open-input, which loads the extractors) */
export const ACCEPTED_FILES = '.html,.htm,.md,.markdown,.txt,.pdf,.epub';

export function isAcceptedFile(name: string): boolean {
  return /\.(?:html?|md|markdown|txt|pdf|epub)$/i.test(name);
}
