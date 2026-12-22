# Final enhancement audit and upgrade roadmap

## Audit result

The final audit covered the MCP server, platform adapters, confirmation flow, artifact handling, process management, schemas, tests, CI, and documentation. The existing Debian tools and the single task router remain the primary interfaces; no second router, platform framework, installer, or signing service was introduced.

Confirmed findings and resolutions:

- **Protocol correctness:** core output schemas had lost their `required` arrays, and successful outputs were not validated at runtime. Required fields are preserved and the MCP server now validates successful outputs with the same AJV schemas used for inputs.
- **Runner forwarding:** `validate_package` dropped `virtServer` when calling `run_autopkgtest`. The option is now forwarded, with runner coverage.
- **Artifact correctness:** a zero exit from a build tool could select an older `.deb`, `.changes`, or APK. Builds now require fresh outputs; Debian artifacts are matched to the generated `.changes` SHA-256 manifest, and Android rejects stale APK selection. Xcode bundle discovery is restricted to the selected derived-data directory.
- **Approval safety:** approval text could contain unquoted paths or context. Commands shown to the user are shell-quoted, path line breaks are rejected, and execution continues to use argument arrays rather than a shell.
- **Desktop metadata:** validation claimed to require `Name` but did not check it. `Name` and non-empty `Exec` are now enforced before elevation.
- **Progress and cancellation:** terminal APT events could arrive before verification, and sparse status output could produce too few events. Progress is monotonic, terminal percentages are held until success, fallback stages are provided, and timeout/cancellation escalates from `SIGTERM` to `SIGKILL` after a bounded grace period.
- **macOS safety and accuracy:** forced `rm -rf` removal was replaced with an existence check and `rm -R`. Build results now report actual `codesign` verification when available; notarization is never claimed or performed automatically.
- **Maintainability:** the type-only schema circular import was removed by moving `ToolDefinition` to shared types. Artifact hashing now streams files instead of loading whole packages into memory.
- **CI supply chain:** GitHub Actions are pinned to full commit SHAs rather than mutable tags.

## Prioritized final top 10

| Rank | Enhancement or consolidation | Impact | Effort | Risk | Decision |
| --- | --- | --- | --- | --- | --- |
| 1 | Enforce MCP input/output contracts and forward all runner options | High | Low | Low | **Implemented** |
| 2 | Bind build results to fresh artifacts and verify Debian manifest hashes | High | Medium | Medium | **Implemented** |
| 3 | Harden workspace paths and human approval command rendering | High | Low | Low | **Implemented** |
| 4 | Clarify router lifecycle semantics without adding another router | High | Low | Low | **Implemented** |
| 5 | Guarantee monotonic progress and bounded timeout/cancellation | High | Medium | Low | **Implemented** |
| 6 | Complete desktop metadata checks and preserve platform token context | Medium-high | Low | Low | **Implemented; context reuse documented** |
| 7 | Stream large artifact hashing and improve macOS bundle/signing reporting | Medium-high | Low | Low | **Implemented** |
| 8 | Pin CI actions to immutable commit SHAs | High | Low | Medium | **Implemented** |
| 9 | Exercise real Android devices, Wine installations, and macOS hosts in CI | High | High | Medium | **Deferred to suitable external runners; fake-toolchain tests are not represented as real-device proof** |
| 10 | Automate Developer ID signing, notarization, MSI, or VSIX distribution | Medium | High | High | **Deferred intentionally; credentials, host-specific trust decisions, and vulnerable packaging dependencies are outside this tool’s safe default scope** |

The deferred items are not hidden behind existing tools. Android and Wine remain explicit portable workflows, macOS native operations require a macOS host, arbitrary MSI installation is not promised, and VSIX packaging remains deferred because of the previously audited dependency-advisory chain.

## Router and platform consolidation

`route_package_task` remains a pure planner. It selects Ubuntu/Debian, Android 13+, Windows/Wine, macOS, Ubuntu script, or desktop-entry flows from explicit platform/action inputs or task keywords. It returns ordered tool names, confirmation requirements, prerequisites, notes, and a success message without executing commands.

- **Full lifecycle semantics:** build, install, run, and removal steps are independent within the existing `full` action. Automatically detected mixed requests include only the requested operations; install-and-uninstall does not trigger a build, and build-and-uninstall does not trigger an install or Wine run. Explicit `action: "full"` requests the complete lifecycle, while an ambiguous full task retains the default build-and-install plan.
- **Scripts and launchers:** a `build` action returns a no-op plan explaining that no compilation step exists; it does not trigger a privileged install. Use `install` for the actual confirmed operation.
- **Android:** Gradle/JDK and Android SDK build-tools scaffold and build APKs; `aapt2` inspects badging; confirmed `adb` install/removal requires an authorized Android 13+ device and verifies package-path state.
- **Windows/Wine:** MinGW cross-compiles portable C/EXE projects; confirmed Wine execution and workspace-local deployment create a launcher and icon. Arbitrary MSI installers are not promised; use a Windows VM for installer-specific requirements.
- **macOS:** Swift/Xcode source scaffolding and bundle inspection are available on Ubuntu, but native builds and `/Applications` changes require macOS 13+. The build reports `codesign` status when available; Developer ID signing and notarization remain separate host workflows.
- **Ubuntu scripts/icons:** confirmed fixed-destination installation and removal cover `/usr/local/bin`, `/usr/share/applications`, and `/usr/share/icons/hicolor`.
- **Safety and progress:** all platform install/remove/run operations use single-use bound confirmation tokens, including non-`sudo` `adb` and Wine operations. Reuse the exact context returned during elevation, especially Windows `appName`/`winePrefix` and desktop `iconName`.

## Upgrade notes

- Existing packages with `debian/compat` continue to work. New scaffolds use `debhelper-compat (= 13)` and do not create `debian/compat`.
- Move to compat 14 only after the target Ubuntu toolchain supports it and the package-specific [debhelper upgrade checklist](https://manpages.debian.org/testing/debhelper/debhelper-compat-upgrade-checklist.7.en.html) has been reviewed.
- `run_autopkgtest` and `validate_package` accept `runner: "direct" | "autopkgtest"` and `virtServer`. The default runner is `direct`, and the default virt server is `null`; the real runner can require privileges and should be used with as-installed tests.
- The MCP stdio server is the primary tool interface. The VS Code extension is optional and can be omitted when another MCP client is used.
- Progress consumers should expect strictly increasing percentages. Duplicate dpkg/APT events are intentionally coalesced, and terminal success is emitted only after verification.
- `audit_log` is an in-memory, bounded metadata view. It does not contain tool arguments, tokens, environment variables, or log bodies.
- The router is additive: existing Debian tool names, defaults, validation gates, and confirmation tokens remain unchanged. Platform context is additionally bound into new platform tokens.
- A Debian build that exits successfully without a new or updated `.changes` file now returns an actionable error instead of selecting stale artifacts. Clean stale outputs and retry.
- Android and Wine progress uses structured stages rather than fabricated device percentages. Every successful install/remove flow ends with a structured success message and 100% progress.
- Native macOS compilation and installation are never simulated on Ubuntu. Notarization and distribution signing are not automated without explicit host credentials and a separate trust workflow.
- CI uses Node.js 24 and full-SHA action references. The Ubuntu 22.04 and 24.04 matrix remains the required regression gate.

## References

- [MCP schema reference](https://modelcontextprotocol.io/specification/2026-07-28/schema)
- [MCP progress specification](https://modelcontextprotocol.io/specification/draft/basic/utilities/progress)
- [MCP cancellation specification](https://modelcontextprotocol.io/specification/draft/basic/utilities/cancellation)
- [OWASP MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html)
- [Debian autopkgtest best practices](https://wiki.debian.org/ContinuousIntegration/AutopkgtestBestPractices)
- [Lintian manual: .changes inputs](https://manpages.debian.org/testing/lintian/lintian.1.en.html)
- [debhelper compatibility upgrade checklist](https://manpages.debian.org/testing/debhelper/debhelper-compat-upgrade-checklist.7.en.html)
- [Android Debug Bridge](https://developer.android.com/tools/adb)
- [Android 13 SDK setup](https://developer.android.com/about/versions/13/setup-sdk)
- [Wine and MinGW reference](https://wiki.winehq.org/Cygwin_and_More)
- [Apple notarization requirements](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)
- [GitHub Actions secure use](https://docs.github.com/en/actions/reference/security/secure-use)
