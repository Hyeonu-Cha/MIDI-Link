import { describe, it, expect } from 'vitest';
import { parseKey } from './keys';
import { splitArgs, joinArgs } from './args';

describe('parseKey', () => {
  it('accepts captured and typed keys the backend supports', () => {
    expect(parseKey(' ')).toBe('space');
    expect(parseKey('ArrowUp')).toBe('up');
    expect(parseKey('Escape')).toBe('esc');
    expect(parseKey('A')).toBe('a');
    expect(parseKey(',')).toBe(',');
    expect(parseKey('F12')).toBe('f12');
  });

  it('rejects keys the backend cannot press', () => {
    for (const key of ['foo', '', '   ', 'F13', 'Control', 'Shift']) expect(parseKey(key)).toBeNull();
  });
});

describe('application arguments', () => {
  it('keeps quoted paths together', () => {
    expect(splitArgs('--open "C:\\My Files\\" --name="a b"')).toEqual(['--open', 'C:\\My Files\\', '--name=a b']);
    expect(splitArgs('   ')).toEqual([]);
  });

  it('round-trips awkward arguments', () => {
    const args = ['plain', '', 'C:\\My Files\\', '{"a": 1}', '"', '--x="y"'];
    expect(splitArgs(joinArgs(args))).toEqual(args);
  });
});
