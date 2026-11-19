import { describe, expect, it } from 'vitest';

import { commandName, gate, tokenize } from '../../src/pty/allowlist.js';

describe('tokenize', () => {
  it('splits on whitespace', () => {
    expect(tokenize('kubectl get pods')).toEqual(['kubectl', 'get', 'pods']);
  });

  it('keeps quoted arguments whole', () => {
    expect(tokenize(`kubectl label pod x note="hello world"`)).toEqual([
      'kubectl',
      'label',
      'pod',
      'x',
      'note=hello world',
    ]);
  });

  it('preserves an intentionally empty argument', () => {
    expect(tokenize(`kubectl annotate pod x note=""`)).toEqual([
      'kubectl',
      'annotate',
      'pod',
      'x',
      'note=',
    ]);
  });

  it('collapses runs of whitespace', () => {
    expect(tokenize('  kubectl    get   pods  ')).toEqual(['kubectl', 'get', 'pods']);
  });
});

describe('commandName', () => {
  it('strips directories and a Windows extension', () => {
    expect(commandName('C:\\tools\\kubectl.exe')).toBe('kubectl');
    expect(commandName('/usr/local/bin/kubectl')).toBe('kubectl');
    expect(commandName('KUBECTL.EXE')).toBe('kubectl');
  });
});

describe('gate', () => {
  it('allows the listed commands', () => {
    for (const command of ['kubectl get pods', 'helm list', 'kubens demo', 'kubectx']) {
      expect(gate(command).ok, command).toBe(true);
    }
  });

  it('refuses anything not on the list', () => {
    const result = gate('rm -rf /');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/not allowed/);
  });

  it('cannot be bypassed by pathing to the binary', () => {
    expect(gate('/bin/sh -c "rm -rf /"').ok).toBe(false);
    expect(gate('C:\\Windows\\System32\\cmd.exe').ok).toBe(false);
  });

  it('refuses shell metacharacters rather than passing them as literal args', () => {
    for (const command of [
      'kubectl get pods | grep web',
      'kubectl get pods && rm -rf /',
      'kubectl get pods; rm -rf /',
      'kubectl get pods > /etc/passwd',
      'kubectl get $(rm -rf /)',
      'kubectl get `rm -rf /`',
    ]) {
      const result = gate(command);
      expect(result.ok, command).toBe(false);
      if (!result.ok) expect(result.reason).toMatch(/shell/);
    }
  });

  it('refuses a newline-smuggled second command', () => {
    expect(gate('kubectl get pods\nrm -rf /').ok).toBe(false);
  });

  it('returns the parsed argv so the caller never re-splits the string', () => {
    const result = gate('kubectl get pods -n demo');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.argv).toEqual(['kubectl', 'get', 'pods', '-n', 'demo']);
  });

  it('treats an empty line as a no-op, not an error worth reporting', () => {
    const result = gate('   ');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('');
  });

  it('honours a custom allowlist', () => {
    expect(gate('git status', ['git']).ok).toBe(true);
    expect(gate('kubectl get pods', ['git']).ok).toBe(false);
  });
});
