//! Hold a system quit until rclone has stopped. GPUI alone allows quit observers 200 ms.
use super::objc::{ObjcBool, Object, Selector, application, class, is_set, selector, send};
use std::{
    ffi::{CStr, c_char},
    sync::atomic::{AtomicU8, Ordering},
};

// NSApplicationTerminateReply in NSApplication.h
const TERMINATE_NOW: usize = 1;
const TERMINATE_LATER: usize = 2;

/// Nothing to wait for, during startup, smoke runs and after shutdown.
const OPEN: u8 = 0;
/// The desktop is running and must shut down first.
const GUARDED: u8 = 1;
/// AppKit asked to quit and the desktop has not seen it yet.
const REQUESTED: u8 = 2;
/// The desktop is shutting down and AppKit waits for the answer.
const WAITING: u8 = 3;

struct Gate(AtomicU8);
static GATE: Gate = Gate(AtomicU8::new(OPEN));

impl Gate {
    fn request(&self) -> usize {
        match self.0.load(Ordering::Relaxed) {
            OPEN => TERMINATE_NOW,
            state => {
                if state == GUARDED {
                    self.0.store(REQUESTED, Ordering::Relaxed);
                }
                TERMINATE_LATER
            }
        }
    }
    fn take(&self) -> bool {
        self.0
            .compare_exchange(REQUESTED, WAITING, Ordering::Relaxed, Ordering::Relaxed)
            .is_ok()
    }
    /// Whether AppKit waits for a reply.
    fn settle(&self, quit: bool) -> bool {
        let next = if quit { OPEN } else { GUARDED };
        matches!(self.0.swap(next, Ordering::Relaxed), REQUESTED | WAITING)
    }
}

unsafe extern "C" {
    fn class_addMethod(
        class: Object,
        name: Selector,
        imp: ShouldTerminate,
        types: *const c_char,
    ) -> ObjcBool;
}
type ShouldTerminate = extern "C" fn(Object, Selector, Object) -> usize;

extern "C" fn should_terminate(_: Object, _: Selector, _: Object) -> usize {
    GATE.request()
}

/// Answer `applicationShouldTerminate:` for GPUI's delegate, which leaves it out.
fn install() -> bool {
    // NSUInteger (id self, SEL _cmd, NSApplication *sender)
    const TYPES: &CStr = c"Q@:@";
    let delegate = class(c"GPUIApplicationDelegate");
    !delegate.is_null()
        && is_set(unsafe {
            class_addMethod(
                delegate,
                selector(c"applicationShouldTerminate:"),
                should_terminate,
                TYPES.as_ptr(),
            )
        })
}

/// Holds system quits until [`settle`]. Dropping it lets them through again.
pub struct Guard(());
impl Guard {
    pub fn new() -> Self {
        if install() {
            GATE.0.store(GUARDED, Ordering::Relaxed);
        } else {
            log::error!("System quit cannot wait for rclone to stop.");
        }
        Self(())
    }
    /// Whether the system asked to quit since the last call.
    pub fn requested(&self) -> bool {
        GATE.take()
    }
}
impl Drop for Guard {
    fn drop(&mut self) {
        settle(true);
    }
}

/// Finish a shutdown. Returns whether a waiting system quit received the answer.
/// Call it without borrowing the app, because AppKit may exit from here.
pub fn settle(quit: bool) -> bool {
    let waiting = GATE.settle(quit);
    if waiting {
        unsafe {
            send!(
                application(), c"replyToApplicationShouldTerminate:",
                ObjcBool::from(quit) => ObjcBool; ()
            )
        };
    }
    waiting
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_system_quit_waits_for_one_shutdown() {
        let gate = Gate(AtomicU8::new(OPEN));
        assert_eq!(gate.request(), TERMINATE_NOW);
        gate.0.store(GUARDED, Ordering::Relaxed);
        assert!(!gate.take());
        assert_eq!(gate.request(), TERMINATE_LATER);
        assert!(gate.take());
        // A second request joins the shutdown that is running.
        assert_eq!(gate.request(), TERMINATE_LATER);
        assert!(!gate.take());
        // A failed install cancels the quit, and the next one waits again.
        assert!(gate.settle(false));
        assert_eq!(gate.request(), TERMINATE_LATER);
        assert!(gate.settle(true));
        assert_eq!(gate.request(), TERMINATE_NOW);
    }

    #[test]
    fn an_ordinary_quit_owes_no_reply() {
        let gate = Gate(AtomicU8::new(GUARDED));
        assert!(!gate.settle(true));
        assert_eq!(gate.request(), TERMINATE_NOW);
    }

    #[test]
    fn gpui_still_leaves_the_quit_question_to_us() {
        assert!(install());
    }
}
