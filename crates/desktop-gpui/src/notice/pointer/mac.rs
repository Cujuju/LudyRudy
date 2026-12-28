use super::*;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::ffi::{c_char, c_void};

type Object = *mut c_void;
type Selector = *const c_void;
#[cfg(target_arch = "aarch64")]
type ObjcBool = bool;
#[cfg(not(target_arch = "aarch64"))]
type ObjcBool = i8;

#[repr(C)]
struct NsPoint {
    x: f64,
    y: f64,
}

#[link(name = "AppKit", kind = "framework")]
#[link(name = "objc")]
unsafe extern "C" {
    fn sel_registerName(name: *const c_char) -> Selector;
    fn objc_msgSend();
}

/// Send an Objective-C message. The caller vouches for the receiver, selector and types.
macro_rules! send {
    ($to:expr, $selector:expr $(, $arg:expr => $type:ty)* ; $ret:ty) => {{
        let call: unsafe extern "C" fn(Object, Selector $(, $type)*) -> $ret =
            std::mem::transmute(objc_msgSend as *const ());
        call($to, sel_registerName($selector.as_ptr()) $(, $arg)*)
    }};
}

/// The NSWindow behind `w`. Test windows have none.
fn ns_window(w: &Window) -> Option<Object> {
    let RawWindowHandle::AppKit(raw) = HasWindowHandle::window_handle(w).ok()?.as_raw() else {
        return None;
    };
    // GPUI's NSView is alive for this call on the main thread.
    let window = unsafe { send!(raw.ns_view.as_ptr(), c"window"; Object) };
    (!window.is_null()).then_some(window)
}

/// # Safety
/// `window` must be a live NSWindow on the main thread, and `setter` must take one BOOL.
unsafe fn set(window: Object, setter: &std::ffi::CStr, on: bool) {
    unsafe { send!(window, setter, ObjcBool::from(on) => ObjcBool; ()) }
}

/// The pointer in window coordinates, wherever it is on screen.
pub(in crate::notice) fn pointer(w: &Window) -> Option<Point<Pixels>> {
    let window = ns_window(w)?;
    // An NSPoint return fits in registers on both Mac architectures.
    let at = unsafe { send!(window, c"mouseLocationOutsideOfEventStream"; NsPoint) };
    // AppKit measures from the bottom left.
    Some(gpui::point(
        px(at.x as f32),
        w.viewport_size().height - px(at.y as f32),
    ))
}

pub(in crate::notice) fn set_click_through(w: &Window, on: bool) {
    if let Some(window) = ns_window(w) {
        unsafe { set(window, c"setIgnoresMouseEvents:", on) };
    }
}

/// Show the popup over other applications, without activating this one.
pub(in crate::notice) fn show_overlay(w: &Window) {
    // NSWindowStyleMaskNonactivatingPanel alone. GPUI's titled panel rounds corners and draws an edge.
    const FRAMELESS: usize = 1 << 7;
    let Some(window) = ns_window(w) else { return };
    unsafe {
        send!(window, c"setStyleMask:", FRAMELESS => usize; ());
        // The cards draw their own shadow.
        set(window, c"setHasShadow:", false);
        // Notices stay up while the application is hidden or inactive.
        set(window, c"setCanHide:", false);
        set(window, c"setHidesOnDeactivate:", false);
        set(window, c"setIgnoresMouseEvents:", true);
        send!(window, c"orderFrontRegardless"; ());
    }
}

// Live checks for the smoke run.
#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn objc_getClass(name: *const c_char) -> Object;
    fn CGWarpMouseCursorPosition(at: NsPoint) -> i32;
    fn CGEventCreateMouseEvent(source: Object, kind: u32, at: NsPoint, button: u32) -> Object;
    fn CGEventPost(tap: u32, event: Object);
}
#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRelease(object: Object);
}

fn is_set(value: ObjcBool) -> bool {
    value != ObjcBool::default()
}

pub(in crate::notice) fn app_hidden() -> bool {
    unsafe {
        let app = send!(objc_getClass(c"NSApplication".as_ptr()), c"sharedApplication"; Object);
        is_set(send!(app, c"isHidden"; ObjcBool))
    }
}
/// Whether the popup is up without having taken the keyboard.
pub(in crate::notice) fn shown_inactive(w: &Window) -> bool {
    ns_window(w).is_some_and(|window| unsafe {
        is_set(send!(window, c"isVisible"; ObjcBool))
            && !is_set(send!(window, c"isKeyWindow"; ObjcBool))
    })
}
/// False behind the lock screen or on a sleeping display, where hit tests cannot reach the popup.
pub(in crate::notice) fn on_screen(w: &Window) -> bool {
    const OCCLUSION_STATE_VISIBLE: usize = 1 << 1;
    ns_window(w).is_some_and(|window| unsafe {
        send!(window, c"occlusionState"; usize) & OCCLUSION_STATE_VISIBLE != 0
    })
}
/// Whether the window server would send a click at `at` to this popup.
pub(in crate::notice) fn takes_click(w: &Window, at: Point<Pixels>) -> bool {
    const BELOW_NOTHING: isize = 0;
    let Some(window) = ns_window(w) else {
        return false;
    };
    let at = NsPoint {
        x: f32::from(at.x).into(),
        y: f32::from(w.viewport_size().height - at.y).into(),
    };
    unsafe {
        let at = send!(window, c"convertPointToScreen:", at => NsPoint; NsPoint);
        let hit = send!(
            objc_getClass(c"NSWindow".as_ptr()),
            c"windowNumberAtPoint:belowWindowWithWindowNumber:",
            at => NsPoint, BELOW_NOTHING => isize; isize
        );
        hit == send!(window, c"windowNumber"; isize)
    }
}
/// Move the real pointer to `at` on the primary display.
pub(in crate::notice) fn warp(at: Point<Pixels>) {
    unsafe { CGWarpMouseCursorPosition(screen_point(at)) };
}
/// Click the real mouse at `at` on the primary display.
pub(in crate::notice) fn click(at: Point<Pixels>) {
    // From CGEventTypes.h
    const HID_TAP: u32 = 0;
    const LEFT_BUTTON: u32 = 0;
    const LEFT_DOWN_THEN_UP: [u32; 2] = [1, 2];
    for kind in LEFT_DOWN_THEN_UP {
        unsafe {
            let event =
                CGEventCreateMouseEvent(std::ptr::null_mut(), kind, screen_point(at), LEFT_BUTTON);
            CGEventPost(HID_TAP, event);
            CFRelease(event);
        }
    }
}
fn screen_point(at: Point<Pixels>) -> NsPoint {
    NsPoint {
        x: f32::from(at.x).into(),
        y: f32::from(at.y).into(),
    }
}
