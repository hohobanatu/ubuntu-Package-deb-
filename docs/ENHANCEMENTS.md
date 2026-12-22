# Enhancement audit and roadmap

## Audit findings

- **Security:** workspace traversal and token replay are covered, but child processes previously inherited sensitive environment keys and the server allowed unbounded concurrent tools. Both are now addressed.
- **Protocol correctness:** progress notifications could repeat a percentage. MCP progress values must increase, so duplicate percentages are now suppressed and terminal install/uninstall stages are operation-specific.
- **Supply chain:** builds had no artifact hashes or reproducible timestamp. Builds now derive `SOURCE_DATE_EPOCH` from `debian/changelog`, request the `reproducible` debhelper option, and return SHA-256 hashes.
- **Packaging maintenance:** the example and scaffold used deprecated `debian/compat`. They now use `Build-Depends: debhelper-compat (= 13)` while preserving compatibility with Ubuntu 22.04 and 24.04.
- **Testing:** direct test execution remains the default, with an opt-in real `autopkgtest` runner. Ubuntu CI has more detailed failure assertions and a dependency audit step.
- **Tooling:** dependencies were upgraded to current compatible releases, CI uses Node.js 24 and current Actions, and `npm audit` reports no vulnerabilities.

## Prioritized enhancements

| Rank | Enhancement | Impact | Effort | Risk | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Strict MCP progress and cancellation semantics | High | Low | Low | Implemented |
| 2 | Secret-safe execution and bounded audit events | High | Medium | Low | Implemented |
| 3 | Bounded tool concurrency | High | Low | Low | Implemented |
| 4 | Reproducible builds and SHA-256 artifact metadata | High | Medium | Low | Implemented |
| 5 | Modern debhelper declaration and upgrade path | Medium-high | Low | Medium | Implemented for compat 13; compat 14 remains toolchain-dependent |
| 6 | Opt-in real autopkgtest runner | High | Medium | Medium | Implemented; direct mode remains the default |
| 7 | Dependency and CI upgrades | High | Low | Medium | Implemented |
| 8 | Ubuntu lintian/piuparts compatibility and diagnostics | High | Medium | Low | Implemented; Ubuntu CI verification pending |
| 9 | VSIX packaging | Medium | High | High | Deferred because the VSCE dependency chain has unresolved advisories |
| 10 | Audit documentation and upgrade guide | Medium | Low | Low | Implemented |
| 11 | Deterministic multi-platform task router and agent-LLM flows | High | High | Medium | Implemented with native-host limits |

## Multi-platform router

`route_package_task` is a pure planning tool. It selects Ubuntu/Debian, Android 13+, Windows/Wine, macOS, Ubuntu script, or desktop-entry flows from explicit platform/action inputs or task keywords. It returns ordered tool names, confirmation requirements, prerequisites, and a success message without executing commands.

- **Android:** Gradle/JDK and Android SDK build-tools scaffold and build APKs; `aapt2` inspects badging; confirmed `adb` install/removal requires an authorized Android 13+ device and verifies package-path state.
- **Windows/Wine:** MinGW cross-compiles portable C/EXE projects; confirmed Wine execution and workspace-local deployment create a launcher and icon. Arbitrary MSI installer support is intentionally not claimed.
- **macOS:** Swift/Xcode source scaffolding and bundle inspection are available on Ubuntu, but native builds and `/Applications` changes require macOS 13+. Produced bundles are explicitly unsigned and not notarized by this tool.
- **Ubuntu scripts/icons:** confirmed fixed-destination installation and removal cover `/usr/local/bin`, `/usr/share/applications`, and `/usr/share/icons/hicolor`.
- **Safety and progress:** all platform install/remove/run operations use single-use bound confirmation tokens, including non-`sudo` `adb` and Wine operations. Structured progress is monotonic and successful operations return success messages.

## Upgrade notes

- Existing packages with `debian/compat` continue to work. New scaffolds use `debhelper-compat (= 13)` and do not create `debian/compat`.
- Move to compat 14 only after the target Ubuntu toolchain supports it and the package-specific [debhelper upgrade checklist](https://manpages.debian.org/testing/debhelper/debhelper-compat-upgrade-checklist.7.en.html) has been reviewed.
- `run_autopkgtest` and `validate_package` accept `runner: "direct" | "autopkgtest"` and `virtServer`. The default runner is `direct`, and the default virt server is `null`; the real runner can require privileges and should be used with as-installed tests.
- The MCP stdio server is the primary tool interface. The VS Code extension is optional and can be omitted when another MCP client is used.
- Progress consumers should expect strictly increasing percentages. Duplicate dpkg/APT events are intentionally coalesced.
- `audit_log` is an in-memory, bounded metadata view. It does not contain tool arguments, tokens, environment variables, or log bodies.
- VSIX packaging is intentionally deferred rather than adding a vulnerable packaging toolchain. The extension and server remain buildable with the existing npm scripts.
- The router is additive: existing Debian tool names, defaults, validation gates, and confirmation tokens remain unchanged. Platform context is additionally bound into new platform tokens.
- Android and Wine progress uses structured stages rather than fabricated device percentages. macOS native build/install tools fail with an actionable macOS-host requirement on other operating systems.

## References

- [MCP progress specification](https://modelcontextprotocol.io/specification/draft/basic/utilities/progress)
- [MCP cancellation specification](https://modelcontextprotocol.io/specification/draft/basic/utilities/cancellation)
- [OWASP MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html)
- [Debian autopkgtest best practices](https://wiki.debian.org/ContinuousIntegration/AutopkgtestBestPractices)
- [debhelper compatibility upgrade checklist](https://manpages.debian.org/testing/debhelper/debhelper-compat-upgrade-checklist.7.en.html)
- [GitHub Actions setup-node](https://github.com/actions/setup-node)
