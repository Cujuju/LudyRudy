//! Register the containing application with ServiceManagement on macOS 13 and newer.
use std::ffi::{c_char, c_void};

type Object = *mut c_void;
type Selector = *const c_void;
#[cfg(target_arch = "aarch64")]
type ObjcBool = bool;
#[cfg(not(target_arch = "aarch64"))]
type ObjcBool = i8;
type AppService = unsafe extern "C" fn(Object, Selector) -> Object;
type Status = unsafe extern "C" fn(Object, Selector) -> isize;
type Change = unsafe extern "C" fn(Object, Selector, *mut Object) -> ObjcBool;

// SMAppServiceStatus in ServiceManagement/SMAppService.h
const NOT_REGISTERED: isize = 0;
const ENABLED: isize = 1;
const REQUIRES_APPROVAL: isize = 2;

#[link(name = "ServiceManagement", kind = "framework")]
#[link(name = "objc")]
unsafe extern "C" {
    fn objc_getClass(name: *const c_char) -> Object;
    fn sel_registerName(name: *const c_char) -> Selector;
    fn objc_msgSend();
    fn objc_autoreleasePoolPush() -> Object;
    fn objc_autoreleasePoolPop(pool: Object);
}

fn service_class() -> Object {
    // Dynamic lookup lets older systems run the application without login item support.
    unsafe { objc_getClass(c"SMAppService".as_ptr()) }
}

pub(super) fn available() -> bool {
    !service_class().is_null()
}

#[test]
fn service_management_is_linked() {
    assert!(available(), "SMAppService needs macOS 13 or newer");
}

struct Pool(Object);
impl Drop for Pool {
    fn drop(&mut self) {
        // Popped on the same engine thread before any autoreleased object can escape.
        unsafe { objc_autoreleasePoolPop(self.0) };
    }
}

pub(super) fn apply(enable: bool) -> Result<(), String> {
    // The selectors below match SMAppService.h. NSInteger is pointer-sized and BOOL is one byte.
    unsafe {
        let _pool = Pool(objc_autoreleasePoolPush());
        let main: AppService = std::mem::transmute(objc_msgSend as *const ());
        let status: Status = std::mem::transmute(objc_msgSend as *const ());
        let change: Change = std::mem::transmute(objc_msgSend as *const ());
        let service = main(
            service_class(),
            sel_registerName(c"mainAppService".as_ptr()),
        );
        if service.is_null() {
            return Err("This application cannot register as a macOS login item.".into());
        }
        let registered = match status(service, sel_registerName(c"status".as_ptr())) {
            NOT_REGISTERED => false,
            ENABLED | REQUIRES_APPROVAL => true,
            _ => return Err("macOS could not find the LudyRudy application bundle.".into()),
        };
        if registered == enable {
            return Ok(());
        }
        let action = if enable {
            c"registerAndReturnError:"
        } else {
            c"unregisterAndReturnError:"
        };
        let ok = change(
            service,
            sel_registerName(action.as_ptr()),
            std::ptr::null_mut(),
        );
        if ok == ObjcBool::default() {
            return Err(
                "Could not update macOS startup. Check System Settings → General → Login Items."
                    .into(),
            );
        }
        Ok(())
    }
}
