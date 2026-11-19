/**
 * The terminal's two modes, and the seam between them.
 *
 * These matter because the default flipped: the pane is a real shell now, and a
 * real shell means every byte the user types has to reach the pty untouched.
 * The old line editor is still there behind --restricted, and still has to gate.
 */

import { describe, expect, it, vi } from 'vitest';

import { PtySession, defaultShell } from '../../src/pty/session.js';
import type { PtyModule } from '../../src/pty/load.js';

interface FakePty {
  written: string[];
  cols: number;
  rows: number;
  file: string;
  args: readonly string[];
}

/** A pty module that records instead of spawning anything. */
function fakePtyModule(): { module: PtyModule; spawned: FakePty[] } {
  const spawned: FakePty[] = [];
  const module = {
    spawn(file: string, args: readonly string[], opts: { cols: number; rows: number }) {
      const record: FakePty = { written: [], cols: opts.cols, rows: opts.rows, file, args };
      spawned.push(record);
      return {
        write: (data: string) => record.written.push(data),
        resize: (cols: number, rows: number) => {
          record.cols = cols;
          record.rows = rows;
        },
        kill: () => undefined,
        onData: () => ({ dispose: () => undefined }),
        onExit: () => ({ dispose: () => undefined }),
      };
    },
  } as unknown as PtyModule;
  return { module, spawned };
}

function session(restricted: boolean, hooks: Record<string, unknown> = {}) {
  const { module, spawned } = fakePtyModule();
  const output: string[] = [];
  const s = new PtySession(
    module,
    { cwd: process.cwd(), cols: 120, rows: 40, restricted, shell: process.execPath },
    { onData: (c) => output.push(c), onExit: () => undefined, ...hooks },
  );
  return { s, spawned, output, text: () => output.join('') };
}

describe('shell mode (the default)', () => {
  it('spawns a shell up front and forwards every byte to it untouched', () => {
    const { s, spawned } = session(false);
    expect(spawned).toHaveLength(1);

    // A control byte the old line editor swallowed, and one it reimplemented.
    s.input('ls\t');
    s.input('\x04');
    s.input('\x03');
    expect(spawned[0]?.written).toEqual(['ls\t', '\x04', '\x03']);
  });

  it('echoes nothing itself — the shell owns the echo', () => {
    const { s, text } = session(false);
    s.input('kubectl get pods\r');
    expect(text()).toBe('');
  });

  it('resizes the live shell rather than only remembering the size', () => {
    const { s, spawned } = session(false);
    s.resize(200, 60);
    expect(spawned[0]?.cols).toBe(200);
    expect(spawned[0]?.rows).toBe(60);
  });

  it('spawns at the size it was constructed with', () => {
    const { spawned } = session(false);
    expect(spawned[0]?.cols).toBe(120);
    expect(spawned[0]?.rows).toBe(40);
  });
});

describe('tracing under a real shell', () => {
  it('reconstructs a typed line so a trace can still be raised', () => {
    const onSubmit = vi.fn();
    const { s } = session(false, { onSubmit });
    for (const char of 'kubectl exec web -- curl http://api\r') s.input(char);

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]?.[0]).toBe('kubectl exec web -- curl http://api');
    expect(onSubmit.mock.calls[0]?.[1]).toEqual([
      'kubectl', 'exec', 'web', '--', 'curl', 'http://api',
    ]);
  });

  it('accounts for backspace', () => {
    const onSubmit = vi.fn();
    const { s } = session(false, { onSubmit });
    s.input('kubectl gey\x7ft pods\r');
    expect(onSubmit.mock.calls[0]?.[0]).toBe('kubectl get pods');
  });

  it('gives up rather than guess when an editing key it cannot model arrives', () => {
    // Tab completion and history rewrite the line server-side in ways this does
    // not model. A missed trace is free; a trace against a line the user never
    // ran would be a lie about their cluster.
    const onSubmit = vi.fn();
    const { s } = session(false, { onSubmit });
    s.input('kubectl exec web -- curl http://api');
    s.input('\t');
    s.input('\r');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('never blocks the keystroke it is watching', () => {
    const { s, spawned } = session(false, { onSubmit: () => undefined });
    s.input('x\r');
    expect(spawned[0]?.written.join('')).toBe('x\r');
  });
});

describe('--restricted', () => {
  it('spawns no shell, and greets with the allowlist', () => {
    const { spawned, text } = session(true);
    expect(spawned).toHaveLength(0);
    expect(text()).toContain('kubectl');
    expect(text()).toContain('--restricted');
  });

  it('echoes what is typed, because nothing else will', () => {
    const { s, text } = session(true);
    s.input('abc');
    expect(text()).toContain('abc');
  });

  it('refuses a command that is not on the allowlist', () => {
    const { s, text } = session(true);
    s.input('rm -rf /\r');
    expect(text()).toMatch(/not allowed|allowlist/i);
  });
});

describe('shell selection across platforms', () => {
  it('asks for a login shell on POSIX and no flag on Windows', () => {
    // Only a login shell reads /etc/zprofile, and on macOS that is the file that
    // runs path_helper — which is how kubectl from the Docker Desktop and gcloud
    // installers gets onto PATH. Windows has no equivalent.
    const { spawned } = session(false);
    if (process.platform === 'win32') {
      expect(spawned[0]?.args).toEqual([]);
    } else {
      expect(spawned[0]?.args).toEqual(['-l']);
    }
  });

  it('honours KUBE_CANVAS_SHELL on every platform', () => {
    // It used to be read only on win32, leaving macOS and Linux users with no
    // way at all to choose their shell — there is no --shell flag either.
    const previous = process.env['KUBE_CANVAS_SHELL'];
    process.env['KUBE_CANVAS_SHELL'] = process.execPath;
    try {
      expect(defaultShell()).toBe(process.execPath);
    } finally {
      if (previous === undefined) delete process.env['KUBE_CANVAS_SHELL'];
      else process.env['KUBE_CANVAS_SHELL'] = previous;
    }
  });

  it.runIf(process.platform !== 'win32')('falls back to /bin/sh, not /bin/bash', () => {
    // $SHELL is genuinely unset in containers, docker exec, systemd units and
    // cron — and bash does not exist on Alpine, the most common base for
    // anything shipping kubectl. /bin/sh is the only path POSIX guarantees.
    const previousShell = process.env['SHELL'];
    const previousOverride = process.env['KUBE_CANVAS_SHELL'];
    delete process.env['SHELL'];
    delete process.env['KUBE_CANVAS_SHELL'];
    try {
      expect(defaultShell()).toBe('/bin/sh');
    } finally {
      if (previousShell !== undefined) process.env['SHELL'] = previousShell;
      if (previousOverride !== undefined) process.env['KUBE_CANVAS_SHELL'] = previousOverride;
    }
  });

  it.runIf(process.platform === 'win32')('prefers PowerShell over cmd on Windows', () => {
    const previous = process.env['KUBE_CANVAS_SHELL'];
    delete process.env['KUBE_CANVAS_SHELL'];
    try {
      expect(defaultShell()).toBe('powershell.exe');
    } finally {
      if (previous !== undefined) process.env['KUBE_CANVAS_SHELL'] = previous;
    }
  });
});
