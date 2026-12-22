import { FC } from 'react';
import { MidiEvent, MidiMessageType } from '../types';

interface MidiMonitorProps {
  lastEvent: MidiEvent | null;
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function noteName(n: number): string {
  return `${NOTE_NAMES[n % 12]}${Math.floor(n / 12) - 1}`;
}

function formatType(type: MidiMessageType): string {
  switch (type) {
    case MidiMessageType.NoteOn: return 'Note On';
    case MidiMessageType.NoteOff: return 'Note Off';
    case MidiMessageType.ControlChange: return 'Control Change';
    case MidiMessageType.ProgramChange: return 'Program Change';
    default: return 'Unknown';
  }
}

const MidiMonitor: FC<MidiMonitorProps> = ({ lastEvent }) => {
  if (!lastEvent) {
    return (
      <div data-testid="midi-no-events" className="space-y-1 py-2">
        <p className="text-xs text-ink-2">Waiting for MIDI input…</p>
        <p className="text-xs text-muted">Press a key or turn a knob</p>
      </div>
    );
  }

  const isNote =
    lastEvent.message_type === MidiMessageType.NoteOn ||
    lastEvent.message_type === MidiMessageType.NoteOff;
  const isCC = lastEvent.message_type === MidiMessageType.ControlChange;

  const primaryLabel = isNote
    ? noteName(lastEvent.data1)
    : isCC
      ? `CC ${String(lastEvent.data1).padStart(2, '0')}`
      : `PC ${String(lastEvent.data1).padStart(2, '0')}`;

  const primaryNumber = isNote ? lastEvent.data1 : isCC ? lastEvent.data2 : lastEvent.data1;
  const meterPercent = isNote
    ? Math.max(0, Math.min(100, Math.round((lastEvent.velocity / 127) * 100)))
    : isCC
      ? Math.max(0, Math.min(100, Math.round((lastEvent.data2 / 127) * 100)))
      : 0;

  return (
    <div data-testid="midi-event" className="space-y-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="measured text-2xl font-medium text-ink leading-none">{primaryLabel}</span>
        <span className="measured text-sm text-cool leading-none">
          {isNote ? `#${primaryNumber}` : primaryNumber}
        </span>
      </div>

      {(isNote || isCC) && (
        <div className="space-y-1">
          <div className="flex justify-between text-xs text-muted">
            <span>{isNote ? 'Velocity' : 'Value'}</span>
            <span className="measured text-ink-2">{isNote ? lastEvent.velocity : lastEvent.data2}</span>
          </div>
          <div className="h-1.5 w-full rounded-chip bg-paper overflow-hidden border border-rule">
            <div
              className="h-full bg-cool transition-transform origin-left duration-100"
              style={{ transform: `scaleX(${meterPercent / 100})` }}
            />
          </div>
        </div>
      )}

      <dl className="space-y-1.5 pt-2 border-t border-rule text-xs">
        <div className="flex justify-between gap-2">
          <dt className="text-muted">Type</dt>
          <dd className="text-ink-2 text-right">{formatType(lastEvent.message_type)}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt className="text-muted">Device</dt>
          <dd className="text-ink-2 truncate max-w-[140px] text-right" title={lastEvent.device_name}>
            {lastEvent.device_name}
          </dd>
        </div>
      </dl>
    </div>
  );
};

export default MidiMonitor;
