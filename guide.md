Yes. You can build a **cross-platform, application-level resource monitor in Rust** for macOS and Windows.

The key is to monitor an application as a **group of related processes**, rather than treating each PID as an independent application.

For example, Google Chrome should be represented like this:

**Google Chrome**

Aggregated application resource usage

CPU

# **24.8%**

RAM

# **1.84 GB**

Network

# **2.4 MB/s**

Associated processes

- Google Chrome

  4.2%

  320 MB
- Chrome Helper (Renderer)

  12.4%

  820 MB
- Chrome Helper (GPU)

  5.1%

  410 MB
- Chrome Helper (Plugin)

  1.3%

  180 MB
- Chrome Helper (Utility)

  1.8%

  110 MB

Illustrative values, not live measurements.

The challenging part isn't collecting CPU or memory usage. It's **correctly identifying which processes belong to which application**, and accurately attributing network traffic.

## **1. Feasibility by operating system**

| Resource                | macOS     | Windows   | Difficulty |
| ----------------------- | --------- | --------- | ---------- |
| CPU usage               | Supported | Supported | Easy       |
| RAM usage               | Supported | Supported | Easy       |
| Disk read/write         | Supported | Supported | Moderate   |
| Network upload/download | Supported | Supported | Hard       |
| GPU usage               | Limited   | Supported | Hard       |
| Energy consumption      | Limited   | Limited   | Hard       |
| Application grouping    | Supported | Supported | Moderate   |

## **2. How to identify processes belonging to an application**

### **macOS**

macOS has a particularly useful application identity system: **Bundle Identifier**.

For Chrome:

`com.google.Chrome`

Its helper executables are typically contained within the main application's bundle.

**Google Chrome.app**

- Contents
- MacOS

  Google Chrome
- Frameworks / … / Helpers

  Chrome Helper.app

  Chrome Helper (Renderer).app

  Chrome Helper (GPU).app

  Chrome Helper (Plugin).app

Aggregate into com.google.Chrome

You can identify these processes using:

- `NSWorkspace.runningApplications` — discover running applications.
- `NSRunningApplication` — retrieve bundle identifiers, paths and PIDs.
- `proc_pidpath()` — retrieve process executable paths.
- Parent PID — identify additional descendant processes.

Rust can access the native AppKit APIs through `objc2-app-kit`.&#x20;

[image](https://www.google.com/s2/favicons?domain=https://developer.apple.com\&sz=32)

Apple Developer Documentation+2



Importantly, matching the outer application bundle also helps identify orphaned helper processes whose original parent has terminated.

### **Windows**

Windows requires a slightly different approach.

**Google\Chrome\Application**

- **chrome.exe**

  Main process
- **chrome.exe**

  \--type=renderer
- **chrome.exe**

  \--type=gpu-process
- **chrome.exe**

  \--type=utility
- **chrome.exe**

  \--type=renderer

Aggregate into Google Chrome

You can combine executable paths, process trees, command-line arguments, executable metadata, Application User Model IDs (AUMID), and package identities.

AUMID provides an application-level identity on Windows, although not every traditional Win32 application exposes a usable explicit ID.&#x20;

[image](https://www.google.com/s2/favicons?domain=https://learn.microsoft.com\&sz=32)

Microsoft Learn+1



**Do not rely solely on process names or parent PIDs** on either platform.

## **3. Rust libraries and native APIs**

| Purpose               | macOS             | Windows                |
| --------------------- | ----------------- | ---------------------- |
| Process enumeration   | `sysinfo`         | `sysinfo`              |
| CPU usage             | `sysinfo`         | `sysinfo`              |
| Basic memory usage    | `sysinfo`         | `sysinfo`              |
| Detailed memory usage | `proc_pid_rusage` | `GetProcessMemoryInfo` |
| App identification    | `objc2-app-kit`   | `windows`              |
| Network monitoring    | `nettop`          | ETW                    |
| Native API bindings   | `libc`, `objc2`   | `windows`              |
| Event tracing         | Platform-specific | `ferrisetw`            |

The primary Rust crates I would use are:

| Crate                                                                          | Role                              |
| ------------------------------------------------------------------------------ | --------------------------------- |
| [sysinfo](https://crates.io/crates/sysinfo?utm_source=chatgpt.com)             | Cross-platform process monitoring |
| [objc2-app-kit](https://crates.io/crates/objc2-app-kit?utm_source=chatgpt.com) | macOS application metadata        |
| [libc](https://crates.io/crates/libc?utm_source=chatgpt.com)                   | macOS native system calls         |
| [windows](https://crates.io/crates/windows?utm_source=chatgpt.com)             | Native Windows APIs               |
| [ferrisetw](https://crates.io/crates/ferrisetw?utm_source=chatgpt.com)         | Windows kernel event tracing      |
| [tokio](https://crates.io/crates/tokio?utm_source=chatgpt.com)                 | Asynchronous collection           |
| [serde](https://crates.io/crates/serde?utm_source=chatgpt.com)                 | Serialization                     |

## **4. Recommended architecture**

You can share most of the Rust codebase while implementing platform-specific collectors.

Storage / Time-series metrics

UI

A possible Rust project structure:

```
src/
├── collectors/
│   ├── mod.rs
│   ├── macos.rs
│   └── windows.rs
├── identity/
│   ├── resolver.rs
│   ├── macos.rs
│   └── windows.rs
├── process_registry.rs
├── aggregator.rs
├── metrics.rs
└── main.rs
```

Your unified data model could look like this:

```
pub struct ApplicationUsage {
    pub app_id: String,
    pub name: String,
    pub process_ids: Vec<u32>,

    pub cpu_percent: f64,
    pub memory_bytes: u64,

    pub network_rx_bytes_per_sec: u64,
    pub network_tx_bytes_per_sec: u64,

    pub disk_read_bytes_per_sec: u64,
    pub disk_write_bytes_per_sec: u64,
}
```

The aggregator and UI wouldn't need to know which operating system they are running on.

## **5. Important technical considerations**

### **CPU: straightforward aggregation**

Sum the CPU usage of all associated processes.

However, normalize CPU usage consistently across platforms. A process consuming four full CPU cores can report 400% under a per-core convention.

### **CPU normalization example**

Logical CPU cores

481632

Aggregated process CPU

**240%**

CPU cores consumed

# **2.40**

Total system CPU capacity

# **30.0%**

### **RAM: avoid double-counting shared memory**

Simply summing Resident Set Size (RSS) can overestimate memory consumption because multiple Chrome processes can share memory pages.

I would use:

| Platform | Preferred metric        |
| -------- | ----------------------- |
| macOS    | `ri_phys_footprint`     |
| Windows  | `PrivateWorkingSetSize` |

macOS physical footprint is available through `proc_pid_rusage()`, while modern Windows exposes private working set through `PROCESS_MEMORY_COUNTERS_EX2`.&#x20;

[image](https://www.google.com/s2/favicons?domain=https://github.com\&sz=32)

GitHub+2



These metrics reduce some shared-memory accounting problems, but they are not semantically identical or exact measurements of unique application RAM.

### **Network: the hardest part**

`sysinfo` provides network-interface statistics, not per-process network usage. You need separate implementations.&#x20;

[image](https://www.google.com/s2/favicons?domain=https://docs.rs\&sz=32)

Rust+1



**macOS**

For an initial implementation, invoke the built-in `nettop` utility from Rust.

```
nettop -P -L 1 -n -x -J bytes_in,bytes_out
```

This provides process-level network byte counters that you can sample, associate with PIDs and aggregate by application.&#x20;

[image](https://www.google.com/s2/favicons?domain=https://www.macsuite.app\&sz=32)

MacSuite+1



For a more advanced implementation, investigate Apple's Network Extension framework or the private NetworkStatistics APIs. The former requires appropriate entitlements and deployment permissions, while the latter carries compatibility risks.

**Windows**

Use **Event Tracing for Windows (ETW)** with TCP/IP and UDP/IP kernel network events.

&#x20;TCP / UDP traffic

**ETW kernel events**

Process ID + bytes + direction

**Rust — ferrisetw**

**Application Identity Resolver**

Google Chrome

&#x20;Download

## **2.1 MB/s**

&#x20;Upload

## **0.3 MB/s**

Illustrative data flow

ETW supports real-time network events with process attribution. Controlling kernel tracing sessions typically requires elevated privileges.&#x20;

[image](https://www.google.com/s2/favicons?domain=https://learn.microsoft.com\&sz=32)

Microsoft Learn+2



## **6. Can application grouping be 100% accurate?**

Not universally. Your identity resolver must account for several edge cases.

| Edge case                 | Solution                               |
| ------------------------- | -------------------------------------- |
| Orphaned helper processes | Bundle or installation path matching   |
| Reused process IDs        | Track PID + process creation time      |
| Electron applications     | Identify the enclosing application     |
| Multiple app instances    | Group by stable application identity   |
| Shared system services    | Mark as shared or unattributed         |
| Short-lived processes     | Event-driven lifecycle monitoring      |
| Protected processes       | Report unavailable metrics             |
| External helper services  | Application-specific attribution rules |

Some resources consumed by shared OS services cannot be reliably attributed to a single application.

## **7. Recommended implementation strategy**

### **01**

**Cross-platform foundation**

sysinfo — PID, parent PID, executable path, CPU, memory and disk usage.

### **02**

**Application identity engine**

macOS bundle resolution and Windows application identity resolution.

### **03**

**Resource aggregation**

Group related processes and sample resource usage every 1–2 seconds.

### **04**

**Native network collectors**

macOS nettop and Windows ETW.

### **05**

**Advanced metrics**

Physical memory accounting, GPU, energy usage and process lifecycle events.

**Rust is an excellent choice for this project.** You can build a native, low-overhead, cross-platform monitoring engine without requiring the monitored applications to be modified.

I would make the `ApplicationIdentityResolver` the core of the architecture rather than the resource collector. Once you reliably establish which processes belong to an application, aggregating their resource usage becomes significantly easier.