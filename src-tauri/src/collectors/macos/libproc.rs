//! Per-process counters from libproc, and the responsible-process lookup
//! Activity Monitor uses to group XPC services under their app.

use std::mem::MaybeUninit;

#[repr(C)]
struct MachTimebase {
    numer: u32,
    denom: u32,
}

unsafe extern "C" {
    fn mach_timebase_info(info: *mut MachTimebase) -> libc::c_int;
}

/// `rusage` reports CPU time in Mach ticks, which are not nanoseconds on
/// Apple silicon.
#[derive(Clone, Copy, Debug)]
pub struct Timebase {
    numer: u64,
    denom: u64,
}

impl Timebase {
    pub fn current() -> Self {
        let mut info = MachTimebase { numer: 1, denom: 1 };
        // SAFETY: `info` is a valid, writable timebase struct.
        let status = unsafe { mach_timebase_info(&mut info) };
        if status != 0 || info.denom == 0 {
            return Self { numer: 1, denom: 1 };
        }
        Self {
            numer: u64::from(info.numer),
            denom: u64::from(info.denom),
        }
    }

    pub fn nanos(self, ticks: u64) -> u64 {
        (u128::from(ticks) * u128::from(self.numer) / u128::from(self.denom)) as u64
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Usage {
    pub cpu_ns: u64,
    pub footprint: u64,
    pub resident: u64,
    pub read: u64,
    pub written: u64,
}

/// `None` for processes the current user may not inspect.
pub fn usage(pid: u32, timebase: Timebase) -> Option<Usage> {
    let mut info = MaybeUninit::<libc::rusage_info_v4>::zeroed();
    // SAFETY: the buffer matches the flavor requested.
    let status = unsafe {
        libc::proc_pid_rusage(
            pid as libc::c_int,
            libc::RUSAGE_INFO_V4,
            info.as_mut_ptr().cast(),
        )
    };
    if status != 0 {
        return None;
    }
    // SAFETY: the kernel filled the struct when it returned success.
    let info = unsafe { info.assume_init() };
    Some(Usage {
        cpu_ns: timebase.nanos(info.ri_user_time.saturating_add(info.ri_system_time)),
        footprint: info.ri_phys_footprint,
        resident: info.ri_resident_size,
        read: info.ri_diskio_bytesread,
        written: info.ri_diskio_byteswritten,
    })
}

type ResponsibleFn = unsafe extern "C" fn(libc::pid_t) -> libc::pid_t;

/// Looked up at run time: the symbol has been stable for years but is not in
/// the public headers.
pub struct Responsibility(Option<ResponsibleFn>);

impl Responsibility {
    pub fn load() -> Self {
        // SAFETY: looking up a symbol in the already-loaded system library.
        let symbol = unsafe {
            libc::dlsym(
                libc::RTLD_DEFAULT,
                c"responsibility_get_pid_responsible_for_pid".as_ptr(),
            )
        };
        if symbol.is_null() {
            return Self(None);
        }
        // SAFETY: the symbol has the signature `pid_t f(pid_t)`.
        Self(Some(unsafe {
            std::mem::transmute::<*mut libc::c_void, ResponsibleFn>(symbol)
        }))
    }

    pub fn of(&self, pid: u32) -> Option<u32> {
        let lookup = self.0?;
        // SAFETY: the function accepts any pid and returns -1 for unknown ones.
        let responsible = unsafe { lookup(pid as libc::pid_t) };
        u32::try_from(responsible).ok().filter(|value| *value > 0)
    }
}
