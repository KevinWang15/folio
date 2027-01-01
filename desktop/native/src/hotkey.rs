//! The search box's shortcut (`global-hotkey`: RegisterHotKey on Windows, Carbon's hot keys on
//! macOS): registered at startup, changed from the app's Settings while the app runs (requests.rs
//! `settings.set`), and let go of while Settings records a new one, so the keys reach the page
//! instead of opening the box.

use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};

use futures::channel::mpsc::UnboundedSender;
use global_hotkey::hotkey::HotKey;
use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};

use crate::app::Event;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Problem {
    /// Not a shortcut `global-hotkey` reads, or no modifier.
    Invalid,
    /// Another app has it (or shortcuts can't be registered at all).
    Taken,
}

impl Problem {
    /// How Settings hears of it (`settings.set`'s error).
    pub fn code(self) -> &'static str {
        match self {
            Problem::Invalid => "shortcutInvalid",
            Problem::Taken => "shortcutTaken",
        }
    }
}

pub struct Hotkeys {
    manager: Option<GlobalHotKeyManager>,
    key: Option<HotKey>,
    /// Whether `key` is registered with the OS now.
    registered: bool,
    /// Let go of while Settings records a shortcut.
    suspended: bool,
    /// The id the event handler answers to: the registered shortcut's, or 0.
    active: Arc<AtomicU32>,
}

impl Hotkeys {
    /// Registers `spec`. Without it the app still runs (the tray, `folio toggle`), and the
    /// problem says why.
    pub fn start(spec: &str, events: UnboundedSender<Event>) -> (Self, Option<Problem>) {
        let active = Arc::new(AtomicU32::new(0));
        let answers = active.clone();
        GlobalHotKeyEvent::set_event_handler(Some(move |e: GlobalHotKeyEvent| {
            if e.state == HotKeyState::Pressed && e.id != 0 && e.id == answers.load(Ordering::Relaxed) {
                let _ = events.unbounded_send(Event::Hotkey);
            }
        }));
        let mut hotkeys = Hotkeys { manager: GlobalHotKeyManager::new().ok(), key: None, registered: false, suspended: false, active };
        let problem = hotkeys.set(spec).err();
        (hotkeys, problem)
    }

    /// Whether the shortcut opens the box (or will, once Settings stops recording).
    pub fn works(&self) -> bool {
        self.registered || (self.suspended && self.key.is_some())
    }

    /// Changes the shortcut to `spec`. The new one is registered before the old one goes: if it
    /// can't be, the old one stays.
    pub fn set(&mut self, spec: &str) -> Result<(), Problem> {
        if !crate::config::has_modifier(spec) {
            return Err(Problem::Invalid);
        }
        let key: HotKey = spec.parse().map_err(|_| Problem::Invalid)?;
        if self.key == Some(key) && (self.registered || self.suspended) {
            return Ok(());
        }
        if !self.suspended {
            let manager = self.manager.as_ref().ok_or(Problem::Taken)?;
            manager.register(key).map_err(|_| Problem::Taken)?;
        }
        self.unregister();
        self.key = Some(key);
        self.registered = !self.suspended;
        self.publish();
        Ok(())
    }

    /// Lets go of the shortcut while Settings records one.
    pub fn suspend(&mut self) {
        self.unregister();
        self.suspended = true;
        self.publish();
    }

    /// Takes the shortcut back after recording; a problem if another app took it meanwhile.
    pub fn resume(&mut self) -> Option<Problem> {
        if !self.suspended {
            return None;
        }
        self.suspended = false;
        let (Some(manager), Some(key)) = (&self.manager, self.key) else { return None };
        let problem = manager.register(key).err().map(|_| Problem::Taken);
        self.registered = problem.is_none();
        self.publish();
        problem
    }

    fn unregister(&mut self) {
        if self.registered
            && let (Some(manager), Some(key)) = (&self.manager, self.key)
        {
            let _ = manager.unregister(key);
        }
        self.registered = false;
    }

    fn publish(&self) {
        let id = if self.registered { self.key.map_or(0, |k| k.id()) } else { 0 };
        self.active.store(id, Ordering::Relaxed);
    }
}
