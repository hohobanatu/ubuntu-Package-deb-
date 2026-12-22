import type { ToolDefinition } from './schemas.js';

const pathProperty = { type: 'string', minLength: 1 };
const tokenProperty = { type: 'string', minLength: 16 };
const progressEventSchema = {
  type: 'object',
  required: ['percent', 'stage', 'message', 'source'],
  properties: {
    percent: { type: 'number', minimum: 0, maximum: 100 },
    stage: { type: 'string' },
    message: { type: 'string' },
    packageName: { type: 'string' },
    source: { type: 'string', enum: ['apt', 'dpkg', 'system', 'adb', 'wine'] }
  },
  additionalProperties: false
};
const successMessage = { type: 'string' };
const withErrorContract = (success: Record<string, unknown>): Record<string, unknown> => ({
  type: 'object',
  ...success,
  properties: {
    ...((success.properties ?? {}) as Record<string, unknown>),
    error: { type: 'string' },
    log_excerpt: { type: 'string' },
    suggested_fix: { type: 'string' },
    next_actions: { type: 'array', items: { type: 'string' } }
  },
  additionalProperties: true
});

function defineTool(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[],
  outputProperties: Record<string, unknown>,
  outputRequired: string[]
): ToolDefinition {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    outputSchema: withErrorContract({
      type: 'object',
      properties: outputProperties,
      required: outputRequired
    })
  };
}

const progressEvents = { type: 'array', items: progressEventSchema };
const finalPercent = { type: 'number', minimum: 0, maximum: 100 };
const packageNamePattern = '^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+$';
const appNamePattern = '^[A-Za-z0-9][A-Za-z0-9+.-]*$';

export const platformToolDefinitions: ToolDefinition[] = [
  defineTool(
    'route_package_task',
    'Plan an end-to-end package task without executing commands, selecting Ubuntu, Android, Windows/Wine, macOS, script, or desktop flows.',
    {
      task: { type: 'string', minLength: 3 },
      platform: { type: 'string', enum: ['auto', 'ubuntu', 'android', 'windows', 'macos'], default: 'auto' },
      action: { type: 'string', enum: ['auto', 'build', 'install', 'uninstall', 'inspect', 'test', 'full'], default: 'auto' }
    },
    ['task'],
    {
      platform: { type: 'string', enum: ['ubuntu', 'android', 'windows', 'macos'] },
      action: { type: 'string', enum: ['build', 'install', 'uninstall', 'inspect', 'test', 'full'] },
      flowType: { type: 'string', enum: ['deb', 'android', 'windows', 'macos', 'ubuntu-script', 'desktop'] },
      flow: {
        type: 'array',
        items: {
          type: 'object',
          required: ['order', 'tool', 'description', 'requiresConfirmation'],
          properties: {
            order: { type: 'number', minimum: 1 },
            tool: { type: 'string' },
            description: { type: 'string' },
            requiresConfirmation: { type: 'boolean' }
          },
          additionalProperties: false
        }
      },
      tools: { type: 'array', items: { type: 'string' } },
      requiresConfirmation: { type: 'boolean' },
      notes: { type: 'array', items: { type: 'string' } },
      successMessage
    },
    ['platform', 'action', 'flowType', 'flow', 'tools', 'requiresConfirmation', 'notes', 'successMessage']
  ),
  defineTool(
    'scaffold_android_project',
    'Create a minimal Android 13+ Gradle project with a launcher activity and vector icon without overwriting existing files.',
    {
      projectDir: pathProperty,
      packageName: { type: 'string', pattern: packageNamePattern },
      appName: { type: 'string', pattern: appNamePattern },
      version: { type: 'string', minLength: 1 },
      versionCode: { type: 'integer', minimum: 1 },
      minSdk: { type: 'integer', minimum: 33, maximum: 35, default: 33 },
      targetSdk: { type: 'integer', minimum: 33, maximum: 35, default: 34 }
    },
    ['projectDir', 'packageName', 'appName', 'version', 'versionCode'],
    {
      projectDir: { type: 'string' },
      generatedFiles: { type: 'array', items: { type: 'string' } },
      minSdk: { type: 'integer' },
      targetSdk: { type: 'integer' },
      successMessage
    },
    ['projectDir', 'generatedFiles', 'minSdk', 'targetSdk', 'successMessage']
  ),
  defineTool(
    'build_apk',
    'Build an Android APK with an existing Gradle wrapper or system Gradle and return its path and SHA-256 hash.',
    {
      projectDir: pathProperty,
      outputDir: pathProperty,
      variant: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9]*$', default: 'debug' },
      allowNetwork: { type: 'boolean', default: false }
    },
    ['projectDir', 'outputDir'],
    {
      apkPath: { type: 'string' },
      buildLog: { type: 'string' },
      sha256: { type: 'object', additionalProperties: { type: 'string' } },
      variant: { type: 'string' },
      successMessage
    },
    ['apkPath', 'buildLog', 'sha256', 'variant', 'successMessage']
  ),
  defineTool(
    'inspect_apk',
    'Inspect APK badging with aapt2, including package identity, version, SDK levels, and Android 13 compatibility.',
    { apkPath: pathProperty },
    ['apkPath'],
    {
      passed: { type: 'boolean' },
      packageName: { type: 'string' },
      versionName: { type: 'string' },
      versionCode: { type: 'string' },
      minSdk: { type: 'string' },
      targetSdk: { type: 'string' },
      supportsAndroid13: { type: 'boolean' },
      rawOutput: { type: 'string' },
      successMessage
    },
    ['passed', 'packageName', 'versionName', 'versionCode', 'minSdk', 'targetSdk', 'supportsAndroid13', 'rawOutput']
  ),
  defineTool(
    'install_apk',
    'Install an APK on a connected Android 13+ device with adb after a bound confirmation token and streamed progress.',
    { apkPath: pathProperty, confirmToken: tokenProperty },
    ['apkPath', 'confirmToken'],
    {
      installed: { type: 'boolean' },
      packageName: { type: 'string' },
      finalPercent,
      installLog: { type: 'string' },
      progressEvents,
      successMessage
    },
    ['installed', 'packageName', 'finalPercent', 'installLog', 'progressEvents', 'successMessage']
  ),
  defineTool(
    'uninstall_apk',
    'Uninstall an Android package with adb after confirmation and verify that its package path is absent.',
    {
      packageName: { type: 'string', pattern: packageNamePattern },
      confirmToken: tokenProperty
    },
    ['packageName', 'confirmToken'],
    {
      removed: { type: 'boolean' },
      log: { type: 'string' },
      progressEvents,
      successMessage
    },
    ['removed', 'log', 'progressEvents', 'successMessage']
  ),
  defineTool(
    'scaffold_windows_project',
    'Create a minimal portable C project for cross-compiling a Windows executable with MinGW.',
    { sourceDir: pathProperty, appName: { type: 'string', pattern: appNamePattern } },
    ['sourceDir', 'appName'],
    {
      sourceDir: { type: 'string' },
      generatedFiles: { type: 'array', items: { type: 'string' } },
      successMessage
    },
    ['sourceDir', 'generatedFiles', 'successMessage']
  ),
  defineTool(
    'build_windows_executable',
    'Cross-compile a C source file into a Windows EXE with x86_64-w64-mingw32-gcc without root privileges.',
    {
      sourceDir: pathProperty,
      outputDir: pathProperty,
      appName: { type: 'string', pattern: appNamePattern },
      entryPoint: pathProperty
    },
    ['sourceDir', 'outputDir', 'appName'],
    {
      exePath: { type: 'string' },
      buildLog: { type: 'string' },
      sha256: { type: 'object', additionalProperties: { type: 'string' } },
      successMessage
    },
    ['exePath', 'buildLog', 'sha256', 'successMessage']
  ),
  defineTool(
    'run_windows_executable',
    'Run a Windows EXE under Wine in a workspace-local prefix after confirmation, with structured output and progress.',
    {
      exePath: pathProperty,
      winePrefix: pathProperty,
      confirmToken: tokenProperty
    },
    ['exePath', 'confirmToken'],
    {
      passed: { type: 'boolean' },
      exitCode: { type: 'number' },
      stdout: { type: 'string' },
      stderr: { type: 'string' },
      progressEvents,
      successMessage
    },
    ['passed', 'exitCode', 'stdout', 'stderr', 'progressEvents']
  ),
  defineTool(
    'install_windows_app',
    'Deploy a portable Windows EXE into a workspace-local Wine prefix and create an Ubuntu launcher and icon.',
    {
      exePath: pathProperty,
      appName: { type: 'string', pattern: appNamePattern },
      winePrefix: pathProperty,
      confirmToken: tokenProperty
    },
    ['exePath', 'appName', 'confirmToken'],
    {
      installed: { type: 'boolean' },
      packageName: { type: 'string' },
      installedExePath: { type: 'string' },
      desktopFilePath: { type: 'string' },
      iconPath: { type: 'string' },
      finalPercent,
      installLog: { type: 'string' },
      progressEvents,
      successMessage
    },
    ['installed', 'packageName', 'installedExePath', 'desktopFilePath', 'iconPath', 'finalPercent', 'installLog', 'progressEvents', 'successMessage']
  ),
  defineTool(
    'uninstall_windows_app',
    'Remove a portable Wine application, its Ubuntu launcher, and its icon after confirmation.',
    {
      appName: { type: 'string', pattern: appNamePattern },
      winePrefix: pathProperty,
      confirmToken: tokenProperty
    },
    ['appName', 'confirmToken'],
    {
      removed: { type: 'boolean' },
      log: { type: 'string' },
      progressEvents,
      successMessage
    },
    ['removed', 'log', 'progressEvents', 'successMessage']
  ),
  defineTool(
    'scaffold_macos_project',
    'Create a minimal Swift macOS 13+ app source project; native compilation still requires macOS.',
    {
      projectDir: pathProperty,
      appName: { type: 'string', pattern: appNamePattern },
      bundleIdentifier: { type: 'string', pattern: packageNamePattern }
    },
    ['projectDir', 'appName'],
    {
      projectDir: { type: 'string' },
      generatedFiles: { type: 'array', items: { type: 'string' } },
      successMessage
    },
    ['projectDir', 'generatedFiles', 'successMessage']
  ),
  defineTool(
    'build_macos_app',
    'Build a native macOS .app bundle on macOS with Swift or Xcode; other hosts receive an actionable requirement error.',
    {
      projectDir: pathProperty,
      outputDir: pathProperty,
      appName: { type: 'string', pattern: appNamePattern },
      scheme: { type: 'string', pattern: appNamePattern }
    },
    ['projectDir', 'outputDir', 'appName'],
    {
      appPath: { type: 'string' },
      buildLog: { type: 'string' },
      sha256: { type: 'object', additionalProperties: { type: 'string' } },
      signed: { type: 'boolean' },
      notarized: { type: 'boolean' },
      successMessage
    },
    ['appPath', 'buildLog', 'sha256', 'signed', 'notarized', 'successMessage']
  ),
  defineTool(
    'inspect_macos_app',
    'Inspect an existing macOS .app bundle, its Info.plist, executable, and signing status without compiling it.',
    { appPath: pathProperty },
    ['appPath'],
    {
      passed: { type: 'boolean' },
      appPath: { type: 'string' },
      bundleIdentifier: { type: 'string' },
      executablePath: { type: 'string' },
      signingStatus: { type: 'string' }
    },
    ['passed', 'appPath', 'bundleIdentifier', 'executablePath', 'signingStatus']
  ),
  defineTool(
    'install_macos_app',
    'Copy a validated .app bundle to /Applications on macOS after explicit confirmation.',
    { appPath: pathProperty, confirmToken: tokenProperty },
    ['appPath', 'confirmToken'],
    {
      installed: { type: 'boolean' },
      appPath: { type: 'string' },
      finalPercent,
      installLog: { type: 'string' },
      progressEvents,
      successMessage
    },
    ['installed', 'appPath', 'finalPercent', 'installLog', 'progressEvents', 'successMessage']
  ),
  defineTool(
    'uninstall_macos_app',
    'Remove a named app from /Applications on macOS after explicit confirmation.',
    { appName: { type: 'string', pattern: appNamePattern }, confirmToken: tokenProperty },
    ['appName', 'confirmToken'],
    {
      removed: { type: 'boolean' },
      log: { type: 'string' },
      progressEvents,
      successMessage
    },
    ['removed', 'log', 'progressEvents', 'successMessage']
  ),
  defineTool(
    'install_ubuntu_script',
    'Install an executable Ubuntu script into /usr/local/bin after confirmation and streamed progress.',
    {
      scriptPath: pathProperty,
      scriptName: { type: 'string', pattern: appNamePattern },
      confirmToken: tokenProperty
    },
    ['scriptPath', 'confirmToken'],
    {
      installed: { type: 'boolean' },
      packageName: { type: 'string' },
      installedPath: { type: 'string' },
      finalPercent,
      installLog: { type: 'string' },
      progressEvents,
      successMessage
    },
    ['installed', 'packageName', 'installedPath', 'finalPercent', 'installLog', 'progressEvents', 'successMessage']
  ),
  defineTool(
    'uninstall_ubuntu_script',
    'Remove a named script from /usr/local/bin after confirmation and verify its absence.',
    {
      scriptName: { type: 'string', pattern: appNamePattern },
      confirmToken: tokenProperty
    },
    ['scriptName', 'confirmToken'],
    {
      removed: { type: 'boolean' },
      log: { type: 'string' },
      progressEvents,
      successMessage
    },
    ['removed', 'log', 'progressEvents', 'successMessage']
  ),
  defineTool(
    'install_desktop_entry',
    'Install an Ubuntu .desktop launcher and optional SVG or PNG icon into fixed system directories after confirmation.',
    {
      desktopFilePath: pathProperty,
      iconPath: pathProperty,
      confirmToken: tokenProperty
    },
    ['desktopFilePath', 'confirmToken'],
    {
      installed: { type: 'boolean' },
      desktopPath: { type: 'string' },
      iconPath: { type: 'string' },
      finalPercent,
      installLog: { type: 'string' },
      progressEvents,
      successMessage
    },
    ['installed', 'desktopPath', 'finalPercent', 'installLog', 'progressEvents', 'successMessage']
  ),
  defineTool(
    'uninstall_desktop_entry',
    'Remove an Ubuntu .desktop launcher and optional icon from fixed system directories after confirmation.',
    {
      desktopName: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9+.-]*\\.desktop$' },
      iconName: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9+.-]*\\.(svg|png)$' },
      confirmToken: tokenProperty
    },
    ['desktopName', 'confirmToken'],
    {
      removed: { type: 'boolean' },
      log: { type: 'string' },
      progressEvents,
      successMessage
    },
    ['removed', 'log', 'progressEvents', 'successMessage']
  )
];
