//! Objective-C messaging for the AppKit calls that GPUI does not expose.
use std::ffi::{CStr, c_char, c_void};

pub(crate) type Object = *mut c_void;
pub(crate) type Selector = *const c_void;
#[cfg(target_arch = "aarch64")]
pub(crate) type ObjcBool = bool;
#[cfg(not(target_arch = "aarch64"))]
pub(crate) type ObjcBool = i8;

#[link(name = "AppKit", kind = "framework")]
#[link(name = "objc")]
unsafe extern "C" {
    fn objc_getClass(name: *const c_char) -> Object;
    fn sel_registerName(name: *const c_char) -> Selector;
    pub(crate) fn objc_msgSend();
}

/// Null when no such class is registered.
pub(crate) fn class(name: &CStr) -> Object {
    unsafe { objc_getClass(name.as_ptr()) }
}
pub(crate) fn selector(name: &CStr) -> Selector {
    unsafe { sel_registerName(name.as_ptr()) }
}
pub(crate) fn is_set(value: ObjcBool) -> bool {
    value != ObjcBool::default()
}
/// The shared NSApplication. Main thread only.
pub(crate) fn application() -> Object {
    unsafe { send!(class(c"NSApplication"), c"sharedApplication"; Object) }
}

/// Send an Objective-C message. The caller vouches for the receiver, selector and types.
macro_rules! send {
    ($to:expr, $selector:expr $(, $arg:expr => $type:ty)* ; $ret:ty) => {{
        let call: unsafe extern "C" fn(
            $crate::platform::objc::Object,
            $crate::platform::objc::Selector
            $(, $type)*
        ) -> $ret = std::mem::transmute($crate::platform::objc::objc_msgSend as *const ());
        call($to, $crate::platform::objc::selector($selector) $(, $arg)*)
    }};
}
pub(crate) use send;
