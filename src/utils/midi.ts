import { MidiEvent, MidiMessageType, TriggerType } from '../types';

export const TRIGGER_LABELS: Record<TriggerType, string> = {
  [TriggerType.Note]: 'Note',
  [TriggerType.ControlChange]: 'CC',
  [TriggerType.ProgramChange]: 'PC',
};

/** What a mapping listens to. */
export interface MidiSource {
  channel: number;
  trigger: TriggerType;
  number: number;
}

/** Extracts the triggerable MIDI source from an incoming event, or null if it does not trigger. */
export function eventToMidiSource(event: MidiEvent): MidiSource | null {
  switch (event.message_type) {
    case MidiMessageType.NoteOn:
      return { channel: event.channel, trigger: TriggerType.Note, number: event.data1 };
    case MidiMessageType.ControlChange:
      if (event.data2 < 64) return null;
      return { channel: event.channel, trigger: TriggerType.ControlChange, number: event.data1 };
    case MidiMessageType.ProgramChange:
      return { channel: event.channel, trigger: TriggerType.ProgramChange, number: event.data1 };
    default:
      return null;
  }
}

/** Same format as `mapping_key` in `src-tauri/src/midi.rs`. */
export function mappingKey({ channel, trigger, number }: MidiSource): string {
  return `${channel}:${TRIGGER_LABELS[trigger].toLowerCase()}:${number}`;
}

export function sourceLabel({ channel, trigger, number }: MidiSource): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `CH ${pad(channel + 1)} : ${TRIGGER_LABELS[trigger]} ${pad(number)}`;
}
