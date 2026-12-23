import { describe, it, expect } from 'vitest';
import { MidiMessageType, TriggerType } from '../types';
import { parseKey } from './keys';
import { splitArgs, joinArgs } from './args';
import { eventToMidiSource } from './midi';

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

describe('eventToMidiSource', () => {
  const base = { device_name: 'Pad', timestamp: 0, channel: 2, data1: 64, data2: 100, velocity: 100 };

  it('extracts NoteOn, CC >= 64, and ProgramChange sources', () => {
    expect(eventToMidiSource({ ...base, message_type: MidiMessageType.NoteOn }))
      .toEqual({ channel: 2, trigger: TriggerType.Note, number: 64 });
    expect(eventToMidiSource({ ...base, message_type: MidiMessageType.ControlChange, data2: 64 }))
      .toEqual({ channel: 2, trigger: TriggerType.ControlChange, number: 64 });
    expect(eventToMidiSource({ ...base, message_type: MidiMessageType.ProgramChange, data2: 0 }))
      .toEqual({ channel: 2, trigger: TriggerType.ProgramChange, number: 64 });
  });

  it('ignores NoteOff, CC < 64, and Unknown events', () => {
    expect(eventToMidiSource({ ...base, message_type: MidiMessageType.NoteOff })).toBeNull();
    expect(eventToMidiSource({ ...base, message_type: MidiMessageType.ControlChange, data2: 63 })).toBeNull();
    expect(eventToMidiSource({ ...base, message_type: MidiMessageType.Unknown })).toBeNull();
  });
});
