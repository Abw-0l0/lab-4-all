/**
 * PATH resolution, where Windows and POSIX genuinely disagree.
 *
 * node-pty calls CreateProcess/execvp directly rather than going through a
 * shell, so this walk is the only thing standing between a typed name and a
 * spawn. Getting it wrong on one platform is invisible on the other, which is
 * exactly how the executable-bit bug survived.
 */

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { findExecutable, resolveCommand, CommandNotFoundError } from '../../src/pty/resolve.js';

const WINDOWS = process.platform === 'win32';

let dirA: string;
let dirB: string;
let originalPath: string | undefined;

beforeAll(() => {
  dirA = mkdtempSync(join(tmpdir(), 'kc-path-a-'));
  dirB = mkdtempSync(join(tmpdir(), 'kc-path-b-'));
  originalPath = process.env['PATH'];
});

afterAll(() => {
  if (originalPath === undefined) delete process.env['PATH'];
  else process.env['PATH'] = originalPath;
  rmSync(dirA, { recursive: true, force: true });
  rmSync(dirB, { recursive: true, force: true });
});

/** Write a file that is executable or not, under the platform's naming rules. */
function put(dir: string, name: string, executable: boolean): string {
  const file = join(dir, WINDOWS ? `${name}.exe` : name);
  writeFileSync(file, WINDOWS ? 'MZ' : '#!/bin/sh\nexit 0\n');
  if (!WINDOWS) chmodSync(file, executable ? 0o755 : 0o644);
  return file;
}

describe('findExecutable', () => {
  it('returns null for a name that is nowhere on PATH', () => {
    process.env['PATH'] = dirA;
    expect(findExecutable('kc-definitely-not-here')).toBeNull();
  });

  it('walks PATH in order', () => {
    put(dirA, 'kc-first', true);
    put(dirB, 'kc-first', true);
    process.env['PATH'] = [dirA, dirB].join(WINDOWS ? ';' : ':');
    expect(findExecutable('kc-first')).toContain('kc-path-a-');
  });

  it('does not return a directory', () => {
    process.env['PATH'] = dirA;
    // dirB's basename is a real entry, but it is a directory, not a program.
    expect(findExecutable('..')).toBeNull();
  });
});

/*
 * POSIX only: execvp requires X_OK and keeps walking when a match is not
 * executable. Windows has no executable bit — CreateProcess keys off the
 * extension — so `statSync().isFile()` is the correct test there and this
 * distinction does not exist.
 */
describe.runIf(!WINDOWS)('the executable bit', () => {
  it('skips a matching file that is not executable, and keeps walking', () => {
    // The exact shape of the bug: a downloaded-but-not-chmod'd binary earlier on
    // PATH used to shadow the real one and surface as an opaque EACCES.
    put(dirA, 'kc-shadow', false);
    const real = put(dirB, 'kc-shadow', true);
    process.env['PATH'] = [dirA, dirB].join(':');

    expect(findExecutable('kc-shadow')).toBe(real);
  });

  it('finds nothing when the only candidate is not executable', () => {
    put(dirA, 'kc-inert', false);
    process.env['PATH'] = dirA;
    expect(findExecutable('kc-inert')).toBeNull();
  });
});

describe('resolveCommand', () => {
  it('throws a named error rather than returning null', () => {
    process.env['PATH'] = dirA;
    expect(() => resolveCommand('kc-definitely-not-here', [])).toThrow(CommandNotFoundError);
  });

  it('passes arguments through untouched', () => {
    put(dirA, 'kc-args', true);
    process.env['PATH'] = dirA;
    expect(resolveCommand('kc-args', ['-l', 'x']).args).toEqual(['-l', 'x']);
  });
});
