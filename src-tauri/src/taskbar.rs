//! The window's large icon on Windows, for the taskbar and Alt+Tab.

use std::ffi::c_void;

use tauri::utils::platform::WINDOWS_APP_ICON_RESOURCE_ID;
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, ICON_BIG, IMAGE_ICON, LR_DEFAULTCOLOR, LoadImageW, SM_CXICON, SM_CYICON,
    SendMessageW, WM_SETICON,
};
use windows::core::PCWSTR;

/// Tauri only sets the small icon, for the title bar.
///
/// Takes a raw handle because Tauri has its own version of the `windows` crate.
pub fn set_icon(window: *mut c_void) -> windows::core::Result<()> {
    // SAFETY: the icon is a resource of this program, and `window` is open. The
    // icon is never freed because the window shows it until the program ends.
    unsafe {
        let icon = LoadImageW(
            Some(GetModuleHandleW(None)?.into()),
            PCWSTR(WINDOWS_APP_ICON_RESOURCE_ID as usize as *const u16),
            IMAGE_ICON,
            GetSystemMetrics(SM_CXICON),
            GetSystemMetrics(SM_CYICON),
            LR_DEFAULTCOLOR,
        )?;
        SendMessageW(
            HWND(window),
            WM_SETICON,
            Some(WPARAM(ICON_BIG as usize)),
            Some(LPARAM(icon.0 as isize)),
        );
    }
    Ok(())
}
