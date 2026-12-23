//! Thin wrappers over the Win32 calls the collector needs.

use std::collections::{HashMap, HashSet};
use std::mem::offset_of;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;

use ntapi::ntexapi::{
    NtQuerySystemInformation, SYSTEM_PROCESS_INFORMATION, SystemProcessInformation,
};
use windows::Win32::Foundation::{
    CloseHandle, ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS, HANDLE, HWND, LPARAM, NTSTATUS,
    STATUS_INFO_LENGTH_MISMATCH, WIN32_ERROR,
};
use windows::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
};
use windows::Win32::Storage::Packaging::Appx::{GetApplicationUserModelId, GetPackageFamilyName};
use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindowThreadProcessId, IsWindowVisible,
};
use windows::core::{BOOL, PCWSTR, PWSTR};

use crate::identity::windows::names_windows_itself;

/// What the kernel's process table records about one process.
#[derive(Clone, Copy, Debug, Default)]
pub struct Counters {
    /// Seconds since the Unix epoch, or 0 when unknown.
    pub start_time: u64,
    pub cpu_time_ns: u64,
    pub private_working_set: u64,
    pub working_set: u64,
    pub read_total: u64,
    pub write_total: u64,
}

/// 100 ns intervals between 1601, where Windows starts counting, and 1970.
const UNIX_EPOCH_TICKS: u64 = 116_444_736_000_000_000;
const TICKS_PER_SECOND: u64 = 10_000_000;

/// Counters for every process by PID.
///
/// The calls that take a process handle need administrator rights for services
/// and other users' processes, and only recent builds of Windows report the
/// private working set through them. The table Task Manager reads has neither
/// limit.
pub fn process_counters() -> Option<HashMap<u32, Counters>> {
    // `u64` elements keep the records aligned.
    let mut buffer = vec![0u64; 64 * 1024];
    let filled = loop {
        let size = u32::try_from(buffer.len() * size_of::<u64>()).ok()?;
        let mut needed = 0u32;
        // SAFETY: the buffer is writable for `size` bytes.
        let status = NTSTATUS(unsafe {
            NtQuerySystemInformation(
                SystemProcessInformation,
                buffer.as_mut_ptr().cast(),
                size,
                &mut needed,
            )
        });
        if status == STATUS_INFO_LENGTH_MISMATCH {
            // Processes may start before the next attempt, so leave room.
            let wanted = needed.max(size) as usize / size_of::<u64>();
            buffer.resize(wanted + wanted / 4, 0);
            continue;
        }
        if status.is_err() {
            return None;
        }
        break (needed as usize).min(size as usize);
    };

    let base = buffer.as_ptr().cast::<u8>();
    // A record ends in a variable number of threads, which are not read.
    let fixed_size = offset_of!(SYSTEM_PROCESS_INFORMATION, Threads);
    let mut table = HashMap::new();
    let mut offset = 0usize;
    while offset + fixed_size <= filled {
        // SAFETY: the record's fixed part lies inside the filled buffer, and
        // every field is plain data.
        let record = unsafe { &*base.add(offset).cast::<SYSTEM_PROCESS_INFORMATION>() };
        // SAFETY: every bit pattern is a valid integer.
        let number = |value: &ntapi::winapi::shared::ntdef::LARGE_INTEGER| {
            u64::try_from(unsafe { *value.QuadPart() }).unwrap_or(0)
        };
        let created = number(&record.CreateTime);
        table.insert(
            record.UniqueProcessId as usize as u32,
            Counters {
                start_time: created.saturating_sub(UNIX_EPOCH_TICKS) / TICKS_PER_SECOND,
                cpu_time_ns: number(&record.UserTime)
                    .saturating_add(number(&record.KernelTime))
                    .saturating_mul(100),
                private_working_set: number(&record.WorkingSetPrivateSize),
                working_set: record.WorkingSetSize as u64,
                read_total: number(&record.ReadTransferCount),
                write_total: number(&record.WriteTransferCount),
            },
        );
        if record.NextEntryOffset == 0 {
            break;
        }
        offset += record.NextEntryOffset as usize;
    }
    Some(table)
}

/// The package a process runs from, if any.
#[derive(Default)]
pub struct PackageIdentity {
    pub aumid: Option<String>,
    pub family: Option<String>,
}

/// `None` when the process belongs to someone this user may not inspect.
pub fn package_identity(pid: u32) -> Option<PackageIdentity> {
    // SAFETY: a failed open is reported as an error, not a bad handle.
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let found = PackageIdentity {
        aumid: process_string(handle, GetApplicationUserModelId),
        family: process_string(handle, GetPackageFamilyName),
    };
    // SAFETY: the handle came from OpenProcess above.
    let _ = unsafe { CloseHandle(handle) };
    Some(found)
}

type StringQuery = unsafe fn(HANDLE, *mut u32, Option<PWSTR>) -> WIN32_ERROR;

fn process_string(handle: HANDLE, query: StringQuery) -> Option<String> {
    let mut length = 0u32;
    // SAFETY: a null buffer asks for the required length.
    let status = unsafe { query(handle, &mut length, None) };
    if status != ERROR_INSUFFICIENT_BUFFER || length == 0 {
        return None;
    }
    let mut buffer = vec![0u16; length as usize];
    // SAFETY: the buffer holds `length` UTF-16 units.
    let status = unsafe { query(handle, &mut length, Some(PWSTR(buffer.as_mut_ptr()))) };
    (status == ERROR_SUCCESS)
        .then(|| wide_to_string(&buffer))
        .flatten()
}

/// Processes that own a visible top-level window.
pub fn window_owners() -> HashSet<u32> {
    unsafe extern "system" fn visit(window: HWND, owners: LPARAM) -> BOOL {
        // SAFETY: `owners` is the set passed to EnumWindows below, which
        // outlives the enumeration.
        let owners = unsafe { &mut *(owners.0 as *mut HashSet<u32>) };
        // SAFETY: `window` is valid for the duration of the callback.
        if unsafe { IsWindowVisible(window) }.as_bool() {
            let mut pid = 0u32;
            // SAFETY: `pid` is writable.
            unsafe { GetWindowThreadProcessId(window, Some(&mut pid)) };
            if pid != 0 {
                owners.insert(pid);
            }
        }
        true.into()
    }

    let mut owners = HashSet::new();
    // SAFETY: the callback only touches `owners` while this call runs.
    let _ = unsafe { EnumWindows(Some(visit), LPARAM(&raw mut owners as isize)) };
    owners
}

/// The application's name from the executable's version resource.
pub fn product_name(path: &Path) -> Option<String> {
    let wide = wide_path(path);
    // SAFETY: `wide` is a null-terminated path.
    let size = unsafe { GetFileVersionInfoSizeW(PCWSTR(wide.as_ptr()), None) };
    if size == 0 {
        return None;
    }
    let mut block = vec![0u8; size as usize];
    // SAFETY: the buffer is exactly the size the previous call reported.
    unsafe { GetFileVersionInfoW(PCWSTR(wide.as_ptr()), None, size, block.as_mut_ptr().cast()) }
        .ok()?;
    let product = version_string(&block, "ProductName");
    match product {
        Some(product) if !names_windows_itself(&product) => Some(product),
        Some(_) => version_string(&block, "FileDescription")
            .or_else(|| Some(path.file_stem()?.to_string_lossy().into_owned())),
        None => version_string(&block, "FileDescription"),
    }
}

/// A string from the version resource, in the language it declares or, as some
/// files declare one they do not contain, in US English.
fn version_string(block: &[u8], name: &str) -> Option<String> {
    let declared = version_value(block, "\\VarFileInfo\\Translation", 1)
        .filter(|translation| translation.len() >= 4)
        .map(|translation| {
            let language = u16::from_le_bytes([translation[0], translation[1]]);
            let codepage = u16::from_le_bytes([translation[2], translation[3]]);
            format!("{language:04x}{codepage:04x}")
        });
    let usual = ["040904b0", "040904e4", "04090000"].map(str::to_string);
    declared.into_iter().chain(usual).find_map(|table| {
        // String values report their length in UTF-16 units, not bytes.
        let value = version_value(block, &format!("\\StringFileInfo\\{table}\\{name}"), 2)?;
        let units: Vec<u16> = value
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        wide_to_string(&units)
    })
}

fn version_value(block: &[u8], path: &str, unit_size: usize) -> Option<Vec<u8>> {
    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    let mut pointer: *mut core::ffi::c_void = std::ptr::null_mut();
    let mut length = 0u32;
    // SAFETY: `block` holds a version resource and the out parameters are valid.
    let found = unsafe {
        VerQueryValueW(
            block.as_ptr().cast(),
            PCWSTR(wide.as_ptr()),
            &mut pointer,
            &mut length,
        )
    };
    if !found.as_bool() || pointer.is_null() || length == 0 {
        return None;
    }
    // SAFETY: the returned range lies inside `block`.
    let bytes = unsafe {
        std::slice::from_raw_parts(pointer.cast::<u8>(), length as usize * unit_size)
    };
    Some(bytes.to_vec())
}

pub fn wide_path(path: &Path) -> Vec<u16> {
    path.as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

pub fn wide_to_string(buffer: &[u16]) -> Option<String> {
    let end = buffer
        .iter()
        .position(|unit| *unit == 0)
        .unwrap_or(buffer.len());
    let text = String::from_utf16_lossy(&buffer[..end]);
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}
