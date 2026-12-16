/** Node APIs used by tests/web-pwa.test.ts (merged with tests/node-shim.d.ts; no @types/node here). */
declare module 'node:fs' {
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void;
  export function mkdtempSync(prefix: string): string;
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
  export function writeFileSync(path: string, data: string): void;
}
declare module 'node:path' {
  export function dirname(path: string): string;
  export function join(...parts: string[]): string;
}
declare module 'node:os' {
  export function tmpdir(): string;
}
declare module 'node:vm' {
  export function runInNewContext(code: string, context: Record<string, unknown>): unknown;
}
declare module 'node:child_process' {
  export function spawnSync(command: string, args: string[], options: { encoding: 'utf8' }):
    { status: number | null; stdout: string; stderr: string };
}
