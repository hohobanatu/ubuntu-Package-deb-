# Ubuntu Deb Builder

Ubuntu Deb Builder’s primary interface is a TypeScript MCP tool server for scaffolding, building, validating, installing, and removing packages. It supports Ubuntu `.deb` packages, Android 13+ APKs, portable Windows EXE apps under Wine, macOS app bundles on macOS hosts, Ubuntu scripts, and desktop launchers/icons. The stdio server can be used directly by any MCP-compatible client. The VS Code extension is an optional convenience client with a progress panel, router-aware chat, and confirmation dialogs.

## Prerequisites

- Ubuntu 22.04 or 24.04
- Node.js 20 or newer
- `dh-make`, `debhelper`, `devscripts`, `lintian`, `piuparts`, and `autopkgtest`
- `dpkg-dev`, `build-essential`, and `sudo` for privileged operations
- `debootstrap` only when creating a piuparts base tarball

Optional platform toolchains:

- Android: JDK, Gradle or a Gradle wrapper, Android SDK build-tools (`aapt2`), and Android platform-tools (`adb`). Device installation requires Android 13 (SDK 33) or newer.
- Windows/Wine: `gcc-mingw-w64-x86-64` and Wine. The portable flow supports C/EXE deployment; arbitrary MSI installers require a Windows VM or another installer host.
- macOS: run `build_macos_app`, `install_macos_app`, and `uninstall_macos_app` on macOS 13+ with Swift or Xcode. Ubuntu can scaffold and inspect bundles but cannot produce or install native macOS binaries.

Install the Ubuntu tools:

```bash
sudo apt-get update
sudo apt-get install -y dh-make devscripts debhelper lintian piuparts autopkgtest build-essential
```

## Install and build

```bash
npm ci
npm run typecheck
npm run build
```

The server entry point is `dist/server/index.js`. The VS Code extension entry point is `dist/extension.js`.

### MCP configuration

Use stdio transport with the workspace as the allowed root:

```json
{
  "mcpServers": {
    "ubuntu-deb-builder": {
      "command": "node",
      "args": ["/absolute/path/to/ubuntu-deb-builder/dist/server/index.js"],
      "env": {
        "UBUNTU_DEB_WORKSPACE": "/absolute/path/to/workspace",
        "UBUNTU_DEB_ALLOW_NETWORK": "0"
      }
    }
  }
}
```

### VS Code development extension

```bash
npm run build
code --extensionDevelopmentPath=/absolute/path/to/ubuntu-deb-builder
```

Open the **Deb Builder Progress** view in the Explorer. The view provides package forms, a simple task chat input, a progress bar, status line, severity-filtered log stream, cancel button, and rollback offer after a cancelled install.

Optional settings:

- `ubuntuDebBuilder.serverCommand`: Node.js executable, default `node`.
- `ubuntuDebBuilder.workspaceRoot`: overrides the allowed workspace root.
- `ubuntuDebBuilder.allowNetwork`: allows network access for build and lint operations.

## Tools

The eight core tools are:

| Tool | Purpose |
| --- | --- |
| `scaffold_debian_package` | Create a minimal `debian/` tree, using `dh_make` when available and a deterministic fallback otherwise. |
| `build_deb` | Inspect required metadata and run `dpkg-buildpackage -us -uc -b`. |
| `lint_deb` | Run lintian and return parsed `E`, `W`, `I`, and `P` tags. |
| `install_deb` | Install a local package with APT status-fd progress after confirmation. |
| `uninstall_deb` | Purge a package after confirmation and verify that dpkg no longer reports it installed. |
| `run_autopkgtest` | Execute a test directly and require exit code 0 with empty stderr. |
| `piuparts_validate` | Run piuparts after confirmation and parse its result markers. |
| `diagnose_failure` | Convert logs into `rootCause`, `suggestedFix`, and `nextActions`. |

Orchestration and platform helpers are also exposed:

- `route_package_task` analyzes a task without executing it and returns the platform, ordered tool flow, confirmation requirements, prerequisites, and success message. `full` includes only the requested build/install/run/removal operations; `action: "full"` explicitly selects the complete lifecycle, while an ambiguous full task retains the default build-and-install plan. A script or launcher `build` action is a no-op plan rather than a privileged install.
- `request_elevation` issues a single-use, five-minute token bound to the operation, target, workspace, platform context, and piuparts base tarball when applicable.
- `validate_package` runs the ordered Debian validation gates and stops with a structured diagnosis on failure.
- `audit_log` returns bounded execution metadata without arguments, tokens, environment variables, or log contents.

Android tools are `scaffold_android_project`, `build_apk`, `inspect_apk`, `install_apk`, and `uninstall_apk`. Windows tools are `scaffold_windows_project`, `build_windows_executable`, `run_windows_executable`, `install_windows_app`, and `uninstall_windows_app`. macOS tools are `scaffold_macos_project`, `build_macos_app`, `inspect_macos_app`, `install_macos_app`, and `uninstall_macos_app`. Ubuntu integration tools are `install_ubuntu_script`, `uninstall_ubuntu_script`, `install_desktop_entry`, and `uninstall_desktop_entry`.

Example router call:

```text
route_package_task({"task": "build and install an Android APK"})
```

The response is a plan, not a command execution. For example, an Android build-and-install flow selects project scaffolding, Gradle build, APK inspection, elevation, and confirmed `adb` installation; adding `uninstall` to the task also adds the confirmed removal step. Windows portable installation creates files only below the configured workspace, including a Wine prefix deployment, launcher, and icon. Ubuntu script and desktop tools use fixed system destinations (`/usr/local/bin`, `/usr/share/applications`, and `/usr/share/icons/hicolor`) only after explicit confirmation. macOS installation is restricted to `/Applications` on macOS.

When reusing a platform token, pass the same context returned by `request_elevation`. In particular, Windows `appName`/`winePrefix` and desktop `iconName` must match the installation context; otherwise the server rejects the token instead of risking removal of a different target.

Every tool has a JSON input schema and output schema in `src/shared/schemas.ts` and `src/shared/platformSchemas.ts`. The server validates both inputs and successful outputs before returning them to the LLM. Failures use this contract:

```json
{
  "error": "Build failed",
  "log_excerpt": "last relevant log lines",
  "suggested_fix": "Actionable correction",
  "next_actions": ["First action", "Second action"]
}
```

## Safety and validation

- No tool runs `sudo` without a valid confirmation token. Commands use `sudo -n`, so a password prompt cannot hang the server.
- The VS Code extension shows a modal containing the shell-quoted command before passing the token to the privileged tool; paths and context are never interpolated into an executed shell command.
- Tokens expire, are single-use, and cannot be replayed for a different operation or target.
- Paths must stay below the configured workspace root and cannot contain `..` segments or line breaks.
- Build and lint use a network namespace when available and otherwise a blackhole proxy environment. Use a disposable container or VM when strict network isolation is required.
- Environment variables, sudo passwords, and GPG passphrases are never included in tool output or logs.
- Build and lint run without root. Piuparts, install, and uninstall require explicit elevation.
- The validation pipeline stops at the first failed gate. A package is never marked `ready` until all required gates pass.
- APT `pmstatus:<pkg>:<percent>:<action>` lines are parsed from stderr. dpkg progress output is a fallback on both stdout and stderr. Progress percentages strictly increase, terminal percentages are held until verification succeeds, and fallback stages ensure install/remove flows emit at least five monotonic events.
- Builds request reproducible output, derive `SOURCE_DATE_EPOCH` from the changelog, require fresh build outputs, and return SHA-256 hashes. Debian `.deb` and `.buildinfo` files are checked against the generated `.changes` SHA-256 manifest; Android builds reject stale APK selection.
- Child processes receive a filtered environment that excludes credential-like keys. Timeouts and cancellation send `SIGTERM` and escalate to `SIGKILL` after a bounded grace period. `audit_log` exposes bounded execution metadata without arguments or secrets.
- `run_autopkgtest` and `validate_package` accept `runner: "direct" | "autopkgtest"`; direct execution remains the default. The real runner also accepts `virtServer`, defaulting to `null`.
- Platform install/remove/run operations require bound confirmation tokens even when they do not use `sudo` (`adb` and Wine execution included). Tokens also bind platform context such as the Wine prefix or fixed destination.
- Android and Wine progress is emitted as monotonic structured stages because those tools do not emit APT `pmstatus` lines. Every successful install/remove flow ends with a structured success message and 100% progress.
- Native macOS compilation and installation are never simulated on Ubuntu. The router and tool errors direct the LLM to a macOS 13+ runner. Build results report `codesign` verification when available; notarization is never performed automatically and distribution requires a separate Developer ID workflow.

The Debian validation gates are static inspection, build artifact production, lintian, piuparts, autopkgtest, and an optional confirmed install/purge smoke test. Lintian runs after the build because it consumes the generated `.changes` file.

See [the enhancement audit and upgrade roadmap](docs/ENHANCEMENTS.md) for prioritized improvements, compatibility notes, and references.

## Hello world walkthrough

Copy the example into your workspace:

```bash
cp -R examples/hello-native /path/to/workspace/hello-native
cd /path/to/workspace/hello-native
```

Scaffold a new package instead, if desired:

```text
scaffold_debian_package({
  "sourceDir": "hello-new",
  "packageName": "hello-new",
  "version": "1.0",
  "maintainer": "Example <example@example.com>",
  "description": "Hello world package",
  "depends": []
})
```

Build and lint the included example:

```text
build_deb({"sourceDir": "hello-native", "outputDir": "dist"})
lint_deb({"changesPath": "dist/hello-native_1.0.0_amd64.changes", "pedantic": false})
run_autopkgtest({"sourceDir": "hello-native", "testName": "hello-smoke"})
```

Request elevation from the IDE, allow the displayed command, and install:

```text
request_elevation({"operation": "install", "target": "dist/hello-native_1.0.0_all.deb"})
install_deb({"debPath": "dist/hello-native_1.0.0_all.deb", "confirmToken": "<token>"})
```

The progress panel reaches 100% with status **Installed**. Run `/usr/bin/hello.sh` to see `Hello from ubuntu-deb-builder`.

Request a separate uninstall token and purge:

```text
request_elevation({"operation": "uninstall", "target": "hello-native"})
uninstall_deb({"packageName": "hello-native", "confirmToken": "<token>"})
```

After removal, `dpkg -l | grep hello-native` returns nothing and `/usr/share/doc/hello-native` is absent.

For piuparts, create a base tarball and request elevation with both paths:

```bash
sudo debootstrap --variant=minbase jammy /tmp/piuparts-root
sudo tar -C /tmp/piuparts-root -czf /path/to/workspace/piuparts-base.tgz .
```

```text
request_elevation({
  "operation": "piuparts",
  "target": "dist/hello-native_1.0.0_all.deb",
  "basetgz": "piuparts-base.tgz"
})
piuparts_validate({
  "debPath": "dist/hello-native_1.0.0_all.deb",
  "basetgz": "piuparts-base.tgz",
  "confirmToken": "<token>"
})
```

## Tests

```bash
npm audit
npm test
npm run test:mcp
npm run test:integration
```

Unit tests cover schemas, error contracts, path safety, token lifecycle, parsers, diagnostics, scaffolding, autopkgtest contracts, mocked privileged progress, task routing, and fake Android/Windows/macOS/Ubuntu toolchains. Fake toolchain tests do not claim that a real Android device, Wine installation, or macOS host was exercised.

Integration tests build the example package and run lintian and autopkgtest. Set `RUN_DEBIAN_INTEGRATION=1` to enable them. Set `RUN_ROOT_INTEGRATION=1` for the real install/purge test and `PIUPARTS_BASETGZ=/path/to/base.tgz` for piuparts.

The GitHub Actions workflow runs typechecking, build, unit tests, and integration tests on both Ubuntu 22.04 and Ubuntu 24.04. CI creates a release-appropriate piuparts base tarball with debootstrap.

## Project layout

```text
src/shared/       JSON schemas, result contracts, and shared types
src/server/       MCP server, tools, safety, parsers, and diagnostics
src/extension/    VS Code client, confirmation flow, and progress webview
examples/         Minimal native hello package
tests/unit/       Deterministic unit and contract tests
tests/integration/ Ubuntu package pipeline tests
.github/workflows/ci.yml
```
