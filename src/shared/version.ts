/**
 * The build's version, from package.json (esbuild `define` in scripts/build.mjs, for
 * every build). Shared code reads it here instead of chrome.runtime.getManifest().
 */
declare const __NOVA_VERSION__: string | undefined;

export const NOVA_VERSION: string = typeof __NOVA_VERSION__ === 'string' ? __NOVA_VERSION__ : '0.0.0-dev';
