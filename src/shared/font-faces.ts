import fontList from './font-list.json';

/**
 * The bundled font files (all SIL Open Font License 1.1, latin subset). font-list.json is
 * the one list: the build copies exactly these files, fonts.css declares exactly these
 * faces for the extension pages, and the in-page overlay injects them from here.
 */
export interface FontFace {
  family: string;
  /** @fontsource package name (also the file name prefix) */
  package: string;
  weight: number;
  style: 'normal' | 'italic';
}

export const FONT_FACES = fontList as readonly FontFace[];

export function fontFileName(face: FontFace): string {
  return `${face.package}-latin-${face.weight}-${face.style}.woff2`;
}

export function buildFontFacesCss(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  return FONT_FACES.map(
    (face) => `@font-face {
  font-family: '${face.family}';
  font-style: ${face.style};
  font-weight: ${face.weight};
  font-display: block;
  src: url('${base}/${fontFileName(face)}') format('woff2');
}
`,
  ).join('\n');
}
