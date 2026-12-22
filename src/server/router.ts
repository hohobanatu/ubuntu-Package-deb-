import { failure } from '../shared/errors.js';

export type RoutePlatform = 'ubuntu' | 'android' | 'windows' | 'macos';
export type RouteAction = 'build' | 'install' | 'uninstall' | 'inspect' | 'test' | 'full';
export type RouteFlowType = 'deb' | 'android' | 'windows' | 'macos' | 'ubuntu-script' | 'desktop';

export interface RouteInput {
  task: string;
  platform?: 'auto' | RoutePlatform;
  action?: 'auto' | RouteAction;
}

interface FlowStep {
  order: number;
  tool: string;
  description: string;
  requiresConfirmation: boolean;
}

const confirmation = (tool: string, description: string): FlowStep => ({
  order: 0,
  tool,
  description,
  requiresConfirmation: true
});

const step = (tool: string, description: string): FlowStep => ({
  order: 0,
  tool,
  description,
  requiresConfirmation: false
});

function detectPlatform(task: string, requested: RouteInput['platform']): RoutePlatform {
  if (requested && requested !== 'auto') {
    return requested;
  }
  const text = task.toLowerCase();
  const keywordCount = (pattern: RegExp): number => (text.match(pattern) ?? []).length;
  const scores: Array<[RoutePlatform, number]> = [
    ['android', keywordCount(/\b(apk|android|gradle|adb)\b/g) * 3],
    ['windows', (keywordCount(/\b(windows|wine|mingw|msi)\b/g) + keywordCount(/\.exe\b/g)) * 3],
    ['macos', (keywordCount(/\b(macos|mac os|xcode|swift|dmg)\b/g) + keywordCount(/\.app\b/g)) * 3],
    ['ubuntu', (text.match(/\b(ubuntu|debian|deb|dpkg|apt|script|desktop|icon)\b/g) ?? []).length]
  ];
  scores.sort((left, right) => right[1] - left[1]);
  return scores[0][1] > 0 ? scores[0][0] : 'ubuntu';
}

function detectAction(task: string, requested: RouteInput['action']): RouteAction {
  if (requested && requested !== 'auto') {
    return requested;
  }
  const text = task.toLowerCase();
  const hasBuild = /\bbuild\b/.test(text);
  const hasInstall = /\binstall\b/.test(text);
  const hasUninstall = /\b(uninstall|remove|purge|delete)\b/.test(text);
  if ([hasBuild, hasInstall, hasUninstall].filter(Boolean).length > 1) {
    return 'full';
  }
  if (hasUninstall) {
    return 'uninstall';
  }
  if (hasInstall) {
    return 'install';
  }
  if (/\brun\b/.test(text)) {
    return 'test';
  }
  if (/\b(inspect|lint|diagnose|check)\b/.test(text)) {
    return 'inspect';
  }
  if (/\b(test|autopkgtest)\b/.test(text)) {
    return 'test';
  }
  if (hasBuild) {
    return 'build';
  }
  return 'full';
}

function flowFor(
  platform: RoutePlatform,
  action: RouteAction,
  flowType: RouteFlowType,
  includeBuild: boolean,
  includeInstall: boolean,
  includeUninstall: boolean
): { flow: FlowStep[]; notes: string[]; successMessage: string } {
  let flow: FlowStep[] = [];
  let notes: string[] = [];
  let successMessage = 'Task completed successfully.';
  if (flowType === 'android') {
    notes = ['Requires a JDK, Gradle or a Gradle wrapper, Android SDK build-tools, and adb for device operations.', 'Device installation requires Android 13 (SDK 33) or newer.'];
    if (action === 'build' || (action === 'full' && includeBuild)) {
      flow.push(step('scaffold_android_project', 'Create the Android project if it does not exist.'), step('build_apk', 'Build the debug APK with Gradle.'), step('inspect_apk', 'Inspect APK identity and SDK metadata.'));
    }
    if (action === 'inspect') {
      flow.push(step('inspect_apk', 'Inspect the selected APK.'));
    }
    if (action === 'install' || (action === 'full' && includeInstall)) {
      flow.push(step('request_elevation', 'Request an IDE confirmation for the exact APK.'), confirmation('install_apk', 'Install or replace the APK on the connected Android 13+ device.'));
      successMessage = 'APK installed successfully on the Android device.';
    }
    if (action === 'uninstall' || (action === 'full' && includeUninstall)) {
      flow.push(step('request_elevation', 'Request an IDE confirmation for the exact Android package.'), confirmation('uninstall_apk', 'Remove the Android package and verify its absence.'));
      successMessage = 'Android package removed successfully.';
    }
    if (action === 'test') {
      flow.push(step('inspect_apk', 'Validate the APK before running device tests.'));
      notes.push('Use an Android device or emulator test runner for executable UI tests.');
    }
  } else if (flowType === 'windows') {
    notes = ['The portable flow cross-compiles C with MinGW and runs or deploys EXE files with Wine.', 'Arbitrary MSI installers are not promised; use a Windows VM for installer-specific requirements.'];
    if (action === 'build' || (action === 'full' && includeBuild)) {
      flow.push(step('scaffold_windows_project', 'Create the portable C project if needed.'), step('build_windows_executable', 'Cross-compile the Windows EXE with MinGW.'));
    }
    if (action === 'test' || (action === 'full' && includeBuild && includeInstall)) {
      flow.push(step('request_elevation', 'Request confirmation before executing an untrusted Windows binary.'), confirmation('run_windows_executable', 'Run the EXE under a workspace-local Wine prefix.'));
      successMessage = 'Windows executable completed successfully under Wine.';
    }
    if (action === 'install' || (action === 'full' && includeInstall)) {
      flow.push(step('request_elevation', 'Request confirmation for the exact portable EXE deployment.'), confirmation('install_windows_app', 'Deploy the EXE and create an Ubuntu launcher and icon.'));
      successMessage = 'Windows portable app installed successfully with an Ubuntu launcher.';
    }
    if (action === 'uninstall' || (action === 'full' && includeUninstall)) {
      flow.push(step('request_elevation', 'Request confirmation for the exact portable app removal.'), confirmation('uninstall_windows_app', 'Remove the portable app, launcher, and icon.'));
      successMessage = 'Windows portable app removed successfully.';
    }
    if (action === 'inspect') {
      flow.push(step('build_windows_executable', 'Validate that the Windows source can be cross-compiled.'));
    }
  } else if (flowType === 'macos') {
    notes = ['Native macOS compilation and /Applications changes require a macOS 13+ host with Swift or Xcode.', 'The tool reports codesign verification but never notarizes; distribution signing requires a separate Developer ID workflow.'];
    if (action === 'build' || action === 'inspect' || (action === 'full' && includeBuild)) {
      flow.push(step('scaffold_macos_project', 'Create the Swift macOS source project if needed.'), step('build_macos_app', 'Build a native .app bundle on macOS.'), step('inspect_macos_app', 'Validate the bundle and executable.'));
    }
    if (action === 'install' || (action === 'full' && includeInstall)) {
      flow.push(step('request_elevation', 'Request confirmation for the exact /Applications destination.'), confirmation('install_macos_app', 'Install the validated .app bundle on macOS.'));
      successMessage = 'macOS app installed successfully in /Applications.';
    }
    if (action === 'uninstall' || (action === 'full' && includeUninstall)) {
      flow.push(step('request_elevation', 'Request confirmation for the exact /Applications destination.'), confirmation('uninstall_macos_app', 'Remove the named app from /Applications.'));
      successMessage = 'macOS app removed successfully.';
    }
    if (action === 'test') {
      flow.push(step('inspect_macos_app', 'Validate the macOS bundle before host testing.'));
    }
  } else if (flowType === 'ubuntu-script') {
    notes = ['Scripts are installed directly into /usr/local/bin; no compilation gate is required.', 'The script source must remain inside the configured workspace.'];
    if (action === 'install' || (action === 'full' && includeInstall)) {
      flow.push(step('request_elevation', 'Request confirmation for the exact /usr/local/bin destination.'), confirmation('install_ubuntu_script', 'Install the script with executable permissions.'));
      successMessage = 'Ubuntu script installed successfully.';
    }
    if (action === 'build') {
      notes.push('Scripts do not have a compilation step; use the install action to install the script.');
      successMessage = 'No script build step is required.';
    }
    if (action === 'uninstall' || (action === 'full' && includeUninstall)) {
      flow.push(step('request_elevation', 'Request confirmation for the exact /usr/local/bin destination.'), confirmation('uninstall_ubuntu_script', 'Remove the script and verify its absence.'));
      successMessage = 'Ubuntu script removed successfully.';
    }
    if (action === 'inspect' || action === 'test') {
      flow.push(step('diagnose_failure', 'Diagnose a supplied script or installation log.'));
    }
  } else if (flowType === 'desktop') {
    notes = ['The launcher and optional icon are installed only into fixed /usr/share destinations after confirmation.'];
    if (action === 'install' || (action === 'full' && includeInstall)) {
      flow.push(step('request_elevation', 'Request confirmation for the exact launcher and icon destinations.'), confirmation('install_desktop_entry', 'Install the Ubuntu launcher and optional icon.'));
      successMessage = 'Ubuntu desktop launcher and icon installed successfully.';
    }
    if (action === 'build') {
      notes.push('Desktop launchers do not have a compilation step; use the install action to install the launcher and icon.');
      successMessage = 'No desktop launcher build step is required.';
    }
    if (action === 'uninstall' || (action === 'full' && includeUninstall)) {
      flow.push(step('request_elevation', 'Request confirmation for the exact launcher and icon destinations.'), confirmation('uninstall_desktop_entry', 'Remove the launcher and optional icon.'));
      successMessage = 'Ubuntu desktop launcher and icon removed successfully.';
    }
    if (action === 'inspect' || action === 'test') {
      flow.push(step('diagnose_failure', 'Diagnose a supplied desktop-entry or installation log.'));
    }
  } else {
    notes = ['The existing Debian validation gates and confirmation tokens remain the default Ubuntu flow.'];
    if (action === 'build' || (action === 'full' && includeBuild)) {
      flow.push(step('scaffold_debian_package', 'Create or update the Debian packaging tree.'), step('build_deb', 'Build the binary package.'), step('lint_deb', 'Run lintian and return parsed tags.'), step('run_autopkgtest', 'Run the package smoke tests.'));
    }
    if (action === 'inspect') {
      flow.push(step('lint_deb', 'Inspect the package with lintian.'), step('diagnose_failure', 'Diagnose any reported failure.'));
    }
    if (action === 'test') {
      flow.push(step('run_autopkgtest', 'Run the package tests with the direct runner.'));
    }
    if (action === 'install' || (action === 'full' && includeInstall)) {
      flow.push(step('request_elevation', 'Request confirmation for the exact .deb artifact.'), confirmation('install_deb', 'Install the package with APT progress.'));
      successMessage = 'Ubuntu package installed successfully.';
    }
    if (action === 'uninstall' || (action === 'full' && includeUninstall)) {
      flow.push(step('request_elevation', 'Request confirmation for the exact package name.'), confirmation('uninstall_deb', 'Purge the package and verify its removal.'));
      successMessage = 'Ubuntu package removed successfully.';
    }
  }
  flow = flow.map((entry, index) => ({ ...entry, order: index + 1 }));
  return { flow, notes, successMessage };
}

export function routePackageTask(input: RouteInput): Record<string, unknown> {
  if (!input.task || input.task.trim().length < 3) {
    throw failure('A task description of at least three characters is required.', {
      suggestedFix: 'Describe the package platform and desired operation.',
      nextActions: ['Example: build and install an Android APK', 'Example: install an Ubuntu script']
    });
  }
  const platform = detectPlatform(input.task, input.platform);
  const action = detectAction(input.task, input.action);
  const text = input.task.toLowerCase();
  let flowType: RouteFlowType = platform === 'ubuntu' ? 'deb' : platform;
  if (platform === 'ubuntu' && /\b(desktop|launcher|icon)\b/.test(text)) {
    flowType = 'desktop';
  } else if (platform === 'ubuntu' && /\b(script|scripts)\b/.test(text) && !/\b(deb|debian|dpkg|package)\b/.test(text)) {
    flowType = 'ubuntu-script';
  }
  const hasBuild = /\bbuild\b/.test(text);
  const hasInstall = /\binstall\b/.test(text);
  const hasUninstall = /\b(uninstall|remove|purge|delete)\b/.test(text);
  const hasRequestedOperation = hasBuild || hasInstall || hasUninstall;
  const implicitFull = action === 'full' && !hasRequestedOperation;
  const includeBuild = input.action === 'full' || hasBuild || implicitFull;
  const includeInstall = input.action === 'full' || hasInstall || implicitFull;
  const includeUninstall = input.action === 'full' || hasUninstall;
  const planned = flowFor(platform, action, flowType, includeBuild, includeInstall, includeUninstall);
  const tools = [...new Set(planned.flow.map((entry) => entry.tool))];
  const notes = action === 'full'
    ? [...planned.notes, 'Full flows include only the requested operations; explicit action full selects the complete lifecycle.']
    : planned.notes;
  return {
    platform,
    action,
    flowType,
    flow: planned.flow,
    tools,
    requiresConfirmation: planned.flow.some((entry) => entry.requiresConfirmation),
    notes,
    successMessage: planned.successMessage
  };
}
