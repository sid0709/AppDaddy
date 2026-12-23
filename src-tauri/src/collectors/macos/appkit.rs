//! Running applications (AppKit) and window ownership (CoreGraphics).

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

use core_foundation::array::{CFArray, CFArrayRef};
use core_foundation::base::{CFType, TCFType};
use core_foundation::dictionary::CFDictionary;
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};
use objc2::rc::autoreleasepool;
use objc2_app_kit::{NSApplicationActivationPolicy, NSWorkspace};

use crate::identity::RunningApp;

pub fn running_apps() -> HashMap<u32, RunningApp> {
    autoreleasepool(|_| {
        let apps = NSWorkspace::sharedWorkspace().runningApplications();
        let mut found = HashMap::new();
        for index in 0..apps.count() {
            let app = apps.objectAtIndex(index);
            let Ok(pid) = u32::try_from(app.processIdentifier()) else {
                continue;
            };
            let bundle_path = app
                .bundleURL()
                .and_then(|url| url.path())
                .map(|path| PathBuf::from(path.to_string()));
            found.insert(
                pid,
                RunningApp {
                    bundle_id: app.bundleIdentifier().map(|value| value.to_string()),
                    bundle_path,
                    localized_name: app.localizedName().map(|value| value.to_string()),
                    regular: app.activationPolicy() == NSApplicationActivationPolicy::Regular,
                },
            );
        }
        found
    })
}

const ON_SCREEN_ONLY: u32 = 1 << 0;
const EXCLUDE_DESKTOP_ELEMENTS: u32 = 1 << 4;

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    static kCGWindowOwnerPID: CFStringRef;
    static kCGWindowLayer: CFStringRef;
    fn CGWindowListCopyWindowInfo(option: u32, relative_to_window: u32) -> CFArrayRef;
}

/// Processes with an ordinary window on screen. Only owner PIDs are read, which
/// needs no screen-recording permission.
pub fn window_owners() -> HashSet<u32> {
    let mut owners = HashSet::new();
    // SAFETY: returns a +1 retained array or null.
    let list = unsafe {
        CGWindowListCopyWindowInfo(ON_SCREEN_ONLY | EXCLUDE_DESKTOP_ELEMENTS, 0)
    };
    if list.is_null() {
        return owners;
    }
    // SAFETY: ownership of the array transfers to the wrapper.
    let list: CFArray<CFDictionary<CFString, CFType>> =
        unsafe { CFArray::wrap_under_create_rule(list) };
    // SAFETY: the keys are constant CFStrings owned by CoreGraphics.
    let (owner_key, layer_key) = unsafe {
        (
            CFString::wrap_under_get_rule(kCGWindowOwnerPID),
            CFString::wrap_under_get_rule(kCGWindowLayer),
        )
    };
    let number = |window: &CFDictionary<CFString, CFType>, key: &CFString| {
        window
            .find(key)
            .and_then(|value| value.downcast::<CFNumber>())
            .and_then(|value| value.to_i64())
    };
    for window in list.iter() {
        if number(&window, &layer_key) != Some(0) {
            continue;
        }
        if let Some(pid) = number(&window, &owner_key).and_then(|pid| u32::try_from(pid).ok()) {
            owners.insert(pid);
        }
    }
    owners
}
