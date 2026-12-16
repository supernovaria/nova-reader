import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NOVA_VERSION } from '../src/shared/version';

describe('version', () => {
  it('falls back to a dev version when not built', () => {
    expect(NOVA_VERSION).toBe('0.0.0-dev');
  });

  it('package.json and manifest.json carry the same version (the build defines it from package.json)', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    const manifest = JSON.parse(readFileSync('manifest.json', 'utf8')) as { version: string };
    expect(pkg.version).toBe(manifest.version);
  });
});
