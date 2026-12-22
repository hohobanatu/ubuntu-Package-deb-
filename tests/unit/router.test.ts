import { describe, expect, it } from 'vitest';
import { routePackageTask } from '../../src/server/router.js';

describe('package task router', () => {
  it('routes an Android build and install to the full APK flow', () => {
    const result = routePackageTask({ task: 'build and install an Android APK' }) as Record<string, unknown>;
    expect(result).toMatchObject({ platform: 'android', action: 'full', flowType: 'android', requiresConfirmation: true });
    expect(result.tools).toEqual(expect.arrayContaining(['scaffold_android_project', 'build_apk', 'inspect_apk', 'install_apk']));
  });

  it('routes Windows Wine execution and portable installation', () => {
    const run = routePackageTask({ task: 'run Windows EXE with Wine' }) as Record<string, unknown>;
    expect(run).toMatchObject({ platform: 'windows', action: 'test', flowType: 'windows' });
    expect(run.tools).toContain('run_windows_executable');
    const install = routePackageTask({ task: 'install Windows app under Ubuntu with Wine', platform: 'windows', action: 'install' }) as Record<string, unknown>;
    expect(install.tools).toContain('install_windows_app');
  });

  it('keeps macOS native requirements visible in the plan', () => {
    const result = routePackageTask({ task: 'build a macOS .app' }) as Record<string, unknown>;
    expect(result).toMatchObject({ platform: 'macos', action: 'build', flowType: 'macos' });
    expect(result.notes).toEqual(expect.arrayContaining([expect.stringMatching(/require.*macOS/i)]));
    expect(result.tools).toContain('build_macos_app');
  });

  it('distinguishes Ubuntu scripts and desktop icons from Debian packages', () => {
    const script = routePackageTask({ task: 'install an Ubuntu script' }) as Record<string, unknown>;
    expect(script).toMatchObject({ platform: 'ubuntu', flowType: 'ubuntu-script' });
    expect(script.tools).toContain('install_ubuntu_script');
    const desktop = routePackageTask({ task: 'install desktop icon' }) as Record<string, unknown>;
    expect(desktop).toMatchObject({ flowType: 'desktop' });
    expect(desktop.tools).toContain('install_desktop_entry');
  });

  it('includes removal in full lifecycle plans only when requested', () => {
    const lifecycle = routePackageTask({ task: 'build, install, and uninstall an Android APK' }) as Record<string, unknown>;
    expect(lifecycle.tools).toEqual(expect.arrayContaining(['install_apk', 'uninstall_apk']));
    const installOnly = routePackageTask({ task: 'build and install an Android APK' }) as Record<string, unknown>;
    expect(installOnly.tools).not.toContain('uninstall_apk');
    const installAndRemove = routePackageTask({ task: 'install and uninstall an Android APK' }) as Record<string, unknown>;
    expect(installAndRemove.tools).toEqual(expect.arrayContaining(['install_apk', 'uninstall_apk']));
    expect(installAndRemove.tools).not.toContain('build_apk');
    expect(installAndRemove.tools).not.toContain('scaffold_android_project');
    const buildAndRemove = routePackageTask({ task: 'build and uninstall an Android APK' }) as Record<string, unknown>;
    expect(buildAndRemove.tools).toEqual(expect.arrayContaining(['build_apk', 'uninstall_apk']));
    expect(buildAndRemove.tools).not.toContain('install_apk');
    const explicitFull = routePackageTask({ task: 'Android APK', action: 'full' }) as Record<string, unknown>;
    expect(explicitFull.tools).toContain('uninstall_apk');
  });

  it('does not turn script or launcher builds into privileged installs', () => {
    const script = routePackageTask({ task: 'build an Ubuntu script' }) as Record<string, unknown>;
    expect(script).toMatchObject({ flowType: 'ubuntu-script', action: 'build', requiresConfirmation: false });
    expect(script.tools).not.toContain('install_ubuntu_script');
    const desktop = routePackageTask({ task: 'build a desktop launcher' }) as Record<string, unknown>;
    expect(desktop).toMatchObject({ flowType: 'desktop', action: 'build', requiresConfirmation: false });
    expect(desktop.tools).not.toContain('install_desktop_entry');
  });

  it('defaults ambiguous tasks to the existing Debian flow', () => {
    const result = routePackageTask({ task: 'build package' }) as Record<string, unknown>;
    expect(result).toMatchObject({ platform: 'ubuntu', flowType: 'deb', action: 'build' });
    expect(result.tools).toEqual(expect.arrayContaining(['build_deb', 'lint_deb']));
  });
});
