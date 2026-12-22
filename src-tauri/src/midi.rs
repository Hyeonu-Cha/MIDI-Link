use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use log::warn;
use midir::{MidiInput, MidiInputConnection, MidiInputPort, Ignore};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MidiEvent {
    pub device_name: String,
    pub timestamp: u64,
    pub message_type: MidiMessageType,
    pub channel: u8,
    pub data1: u8,
    pub data2: u8,
    pub velocity: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum MidiMessageType {
    NoteOn,
    NoteOff,
    ControlChange,
    ProgramChange,
    Unknown,
}

/// The kind of MIDI message a mapping reacts to. Notes, CCs and programs share
/// the same 0-127 number range, so the number alone is ambiguous.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum TriggerType {
    #[default]
    Note,
    ControlChange,
    ProgramChange,
}

impl TriggerType {
    pub fn key(self) -> &'static str {
        match self {
            TriggerType::Note => "note",
            TriggerType::ControlChange => "cc",
            TriggerType::ProgramChange => "pc",
        }
    }
}

/// Key of a mapping inside a profile, e.g. `0:note:60`.
pub fn mapping_key(channel: u8, trigger: TriggerType, number: u8) -> String {
    format!("{}:{}:{}", channel, trigger.key(), number)
}

/// Decides which MIDI events count as a "press".
#[derive(Default)]
pub struct TriggerDetector {
    /// CCs currently at or above the threshold: (device, channel, controller).
    held_ccs: HashSet<(String, u8, u8)>,
}

impl TriggerDetector {
    /// Returns the mapping key to trigger, if any. Notes fire on NoteOn. A CC fires
    /// once when it rises to 64 or more, and re-arms when it drops below, so
    /// buttons fire once per press and turning a knob does not fire on every step.
    pub fn detect(&mut self, event: &MidiEvent) -> Option<String> {
        let trigger = match event.message_type {
            MidiMessageType::NoteOn => TriggerType::Note,
            MidiMessageType::ProgramChange => TriggerType::ProgramChange,
            MidiMessageType::ControlChange => {
                let cc = (event.device_name.clone(), event.channel, event.data1);
                if event.data2 < 64 {
                    self.held_ccs.remove(&cc);
                    return None;
                }
                if !self.held_ccs.insert(cc) {
                    return None;
                }
                TriggerType::ControlChange
            }
            MidiMessageType::NoteOff | MidiMessageType::Unknown => return None,
        };
        Some(mapping_key(event.channel, trigger, event.data1))
    }
}

pub struct MidiHandler {
    input: MidiInput,
    connections: Vec<MidiInputConnection<()>>,
    event_sender: Option<Sender<MidiEvent>>,
    event_receiver: Arc<Mutex<Option<Receiver<MidiEvent>>>>,
}

impl MidiHandler {
    pub fn new() -> Result<Self, Box<dyn std::error::Error>> {
        let mut midi_in = MidiInput::new("MIDI-Link Input")?;
        midi_in.ignore(Ignore::None);

        let (sender, receiver) = mpsc::channel();

        Ok(MidiHandler {
            input: midi_in,
            connections: Vec::new(),
            event_sender: Some(sender),
            event_receiver: Arc::new(Mutex::new(Some(receiver))),
        })
    }

    pub fn scan_devices(&self) -> Result<Vec<String>, Box<dyn std::error::Error>> {
        let ports = self.input.ports();
        let mut device_names = Vec::new();

        for port in &ports {
            if let Ok(name) = self.input.port_name(port) {
                device_names.push(name);
            }
        }

        Ok(device_names)
    }

    /// Connects to every available port and returns the names of the connected ones.
    /// A port that cannot be opened (e.g. in use by a DAW) is skipped; it is only an
    /// error when there are ports but none could be opened.
    pub fn start_listening(&mut self) -> Result<Vec<String>, Box<dyn std::error::Error>> {
        let sender = self.event_sender.take()
            .ok_or("MIDI listener already started — cannot start listening twice")?;
        let mut connected = Vec::new();
        let mut last_error = None;

        for (i, port) in self.input.ports().iter().enumerate() {
            match self.connect_port(i, port, sender.clone()) {
                Ok((name, connection)) => {
                    self.connections.push(connection);
                    connected.push(name);
                }
                Err(e) => {
                    warn!("Skipping MIDI port {}: {}", i, e);
                    last_error = Some(e);
                }
            }
        }

        match last_error {
            Some(e) if connected.is_empty() => Err(e),
            _ => Ok(connected),
        }
    }

    fn connect_port(
        &self,
        index: usize,
        port: &MidiInputPort,
        sender: Sender<MidiEvent>,
    ) -> Result<(String, MidiInputConnection<()>), Box<dyn std::error::Error>> {
        let name = self.input.port_name(port)?;
        let device_name = name.clone();

        // Each connection needs its own MidiInput
        let mut midi_in = MidiInput::new(&format!("MIDI-Link Input {}", index))?;
        midi_in.ignore(Ignore::None);
        let connection = midi_in.connect(
            port,
            &format!("midi-link-input-{}", index),
            move |timestamp, message, _| {
                if let Some(midi_event) = parse_midi_message(&device_name, timestamp, message) {
                    let _ = sender.send(midi_event);
                }
            },
            (),
        ).map_err(|e| format!("{}: {}", name, e))?;
        Ok((name, connection))
    }

    pub fn get_event_receiver(&self) -> Arc<Mutex<Option<Receiver<MidiEvent>>>> {
        self.event_receiver.clone()
    }
}

pub(crate) fn parse_midi_message(device_name: &str, timestamp: u64, message: &[u8]) -> Option<MidiEvent> {
    if message.is_empty() {
        return None;
    }

    let status = message[0];
    let channel = status & 0x0F;
    let command = status & 0xF0;

    let (data1, data2) = match message.len() {
        1 => (0, 0),
        2 => (message[1], 0),
        _ => (message[1], message[2]),
    };

    let message_type = match command {
        0x90 if data2 > 0 => MidiMessageType::NoteOn,
        0x80 | 0x90 => MidiMessageType::NoteOff, // Note on with velocity 0 is note off
        0xB0 => MidiMessageType::ControlChange,
        0xC0 => MidiMessageType::ProgramChange,
        _ => MidiMessageType::Unknown,
    };

    Some(MidiEvent {
        device_name: device_name.to_string(),
        timestamp,
        message_type,
        channel,
        data1,
        data2,
        velocity: data2,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_empty_message_returns_none() {
        assert!(parse_midi_message("device", 0, &[]).is_none());
    }

    #[test]
    fn parse_note_on() {
        // 0x90 = NoteOn channel 0, note 60, velocity 100
        let event = parse_midi_message("keys", 1000, &[0x90, 60, 100]).unwrap();
        assert!(matches!(event.message_type, MidiMessageType::NoteOn));
        assert_eq!(event.channel, 0);
        assert_eq!(event.data1, 60);
        assert_eq!(event.data2, 100);
        assert_eq!(event.velocity, 100);
        assert_eq!(event.device_name, "keys");
        assert_eq!(event.timestamp, 1000);
    }

    #[test]
    fn parse_note_on_channel_5() {
        // 0x95 = NoteOn channel 5
        let event = parse_midi_message("pad", 0, &[0x95, 48, 80]).unwrap();
        assert!(matches!(event.message_type, MidiMessageType::NoteOn));
        assert_eq!(event.channel, 5);
        assert_eq!(event.data1, 48);
    }

    #[test]
    fn parse_note_on_velocity_zero_is_note_off() {
        // NoteOn with velocity 0 should be interpreted as NoteOff
        let event = parse_midi_message("keys", 0, &[0x90, 60, 0]).unwrap();
        assert!(matches!(event.message_type, MidiMessageType::NoteOff));
    }

    #[test]
    fn parse_note_off() {
        // 0x80 = NoteOff channel 0
        let event = parse_midi_message("keys", 0, &[0x80, 60, 64]).unwrap();
        assert!(matches!(event.message_type, MidiMessageType::NoteOff));
        assert_eq!(event.data1, 60);
    }

    #[test]
    fn parse_control_change() {
        // 0xB0 = ControlChange channel 0, CC 1 (mod wheel), value 127
        let event = parse_midi_message("knobs", 0, &[0xB0, 1, 127]).unwrap();
        assert!(matches!(event.message_type, MidiMessageType::ControlChange));
        assert_eq!(event.data1, 1);
        assert_eq!(event.data2, 127);
    }

    #[test]
    fn parse_program_change() {
        // 0xC0 = ProgramChange channel 0, program 5
        let event = parse_midi_message("synth", 0, &[0xC0, 5]).unwrap();
        assert!(matches!(event.message_type, MidiMessageType::ProgramChange));
        assert_eq!(event.data1, 5);
        assert_eq!(event.data2, 0); // program change has no data2
    }

    #[test]
    fn parse_unknown_status() {
        // 0xF0 = SysEx (not handled)
        let event = parse_midi_message("device", 0, &[0xF0, 0x7E, 0x7F]).unwrap();
        assert!(matches!(event.message_type, MidiMessageType::Unknown));
    }

    #[test]
    fn parse_single_byte_message() {
        let event = parse_midi_message("device", 0, &[0xF8]).unwrap();
        assert_eq!(event.data1, 0);
        assert_eq!(event.data2, 0);
    }

    #[test]
    fn parse_two_byte_message() {
        // Program Change is 2 bytes
        let event = parse_midi_message("device", 0, &[0xC0, 42]).unwrap();
        assert_eq!(event.data1, 42);
        assert_eq!(event.data2, 0);
    }

    #[test]
    fn parse_all_channels() {
        for ch in 0u8..16 {
            let event = parse_midi_message("dev", 0, &[0x90 | ch, 60, 100]).unwrap();
            assert_eq!(event.channel, ch);
        }
    }

    fn detect(detector: &mut TriggerDetector, message: &[u8]) -> Option<String> {
        detector.detect(&parse_midi_message("dev", 0, message).unwrap())
    }

    #[test]
    fn note_fires_on_press_only() {
        let mut d = TriggerDetector::default();
        assert_eq!(detect(&mut d, &[0x90, 60, 100]).as_deref(), Some("0:note:60"));
        assert_eq!(detect(&mut d, &[0x90, 60, 0]), None);
        assert_eq!(detect(&mut d, &[0x80, 60, 64]), None);
    }

    #[test]
    fn cc_fires_once_per_rise_and_does_not_collide_with_note() {
        let mut d = TriggerDetector::default();
        assert_eq!(detect(&mut d, &[0xB2, 60, 63]), None);
        assert_eq!(detect(&mut d, &[0xB2, 60, 64]).as_deref(), Some("2:cc:60"));
        assert_eq!(detect(&mut d, &[0xB2, 60, 127]), None);
        assert_eq!(detect(&mut d, &[0xB2, 60, 0]), None);
        assert_eq!(detect(&mut d, &[0xB2, 60, 127]).as_deref(), Some("2:cc:60"));
    }

    #[test]
    fn program_change_fires_and_clock_does_not() {
        let mut d = TriggerDetector::default();
        assert_eq!(detect(&mut d, &[0xC0, 5]).as_deref(), Some("0:pc:5"));
        assert_eq!(detect(&mut d, &[0xF8]), None);
    }
}
