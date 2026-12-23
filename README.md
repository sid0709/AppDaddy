<img src="assets/avatar.png" width="128" alt="AppDaddy avatar">

# AppDaddy

Resource monitor for macOS and Windows that reports **applications**, not
processes: helpers, renderers, GPU processes and spawned tools are counted under
the app they belong to. CPU, memory without double-counting shared pages,
network, disk, process lifecycle and history.

Built with Tauri 2: a Rust engine and a TypeScript interface.

## Requirements

[Node.js](https://nodejs.org) 22.12 or newer and [Rust](https://rustup.rs), plus:

- **macOS**: Xcode Command Line Tools (`xcode-select --install`).
- **Windows 10 or 11**: Visual Studio Build Tools with "Desktop development with
  C++". WebView2 is part of Windows 11; the installer adds it to Windows 10.

## Run

```bash
npm install
```

```bash
npm run tauri dev
```

## Build

```bash
npm run tauri build
```

This makes a `.dmg` on macOS, and a setup `.exe` and an `.msi` on Windows, in
`src-tauri/target/release/bundle`. Every push also builds both on GitHub; the
installers are attached to the run under **Actions**. They are not signed with a
developer certificate, so the first launch shows a Gatekeeper or SmartScreen
warning.

## Worth knowing

- **History** is kept in memory from launch and is not written to disk.
- **Motion** stops while the window is not focused; values keep updating.
- **ENGINE** in the header is the monitoring engine only. AppDaddy's row in the
  Apps table also includes the processes that draw the window.
- **Network** counts include traffic between local processes, so apps behind a
  local proxy still show their traffic.
- **macOS memory** is the footprint, which includes compressed and swapped
  pages, so the total can exceed installed RAM.
- **macOS attribution** uses a private system call to find the app responsible
  for a helper service. That is fine for direct distribution, not for the Mac
  App Store.
- **Windows network** needs administrator rights: right-click AppDaddy and choose
  "Run as administrator". Everything else works without them.
- **Windows memory** is the private working set, the figure Task Manager shows.

## Layout

| Path | Contents |
| --- | --- |
| `src-tauri/src` | Collectors, identity resolver, registry, aggregator, history |
| `src` | Views, charts and styles |
| `assets` | The logo, as SVG, and what is generated from it |
| `scripts` | Icon builder and the Windows checks that run on GitHub |

Tests: `cargo test --lib` in `src-tauri`. Add `-- --ignored --nocapture
--test-threads=1` to also sample the machine you are on (as administrator on
Windows).

Icons: edit `assets/avatar.svg`, or `assets/avatar-small.svg` for 32 pixels and
less, then run `npm run icons`.
