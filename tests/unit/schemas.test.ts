import { describe, expect, it } from 'vitest';
import { Ajv } from 'ajv';
import { errorContractJsonSchema, toolDefinitions } from '../../src/shared/schemas.js';

const ajv = new Ajv({ allErrors: true, strict: false });

const validInputs: Record<string, Record<string, unknown>> = {
  scaffold_debian_package: {
    sourceDir: 'pkg',
    packageName: 'hello',
    version: '1.0',
    maintainer: 'Example <example@example.com>',
    description: 'Hello package',
    depends: []
  },
  build_deb: { sourceDir: 'pkg', outputDir: 'dist' },
  lint_deb: { changesPath: 'dist/hello.changes', pedantic: false },
  install_deb: { debPath: 'dist/hello.deb', confirmToken: 'a'.repeat(32) },
  uninstall_deb: { packageName: 'hello', confirmToken: 'a'.repeat(32) },
  run_autopkgtest: { sourceDir: 'pkg', testName: 'smoke' },
  piuparts_validate: {
    debPath: 'dist/hello.deb',
    basetgz: 'base.tgz',
    confirmToken: 'a'.repeat(32)
  },
  diagnose_failure: { log: 'failure', tool: 'build' },
  request_elevation: { operation: 'install', target: 'dist/hello.deb' },
  audit_log: { limit: 10 },
  validate_package: {
    sourceDir: 'pkg',
    outputDir: 'dist',
    basetgz: 'base.tgz',
    testName: 'smoke'
  },
  route_package_task: { task: 'build and install an Android APK' },
  scaffold_android_project: {
    projectDir: 'android',
    packageName: 'com.example.hello',
    appName: 'Hello',
    version: '1.0',
    versionCode: 1
  },
  build_apk: { projectDir: 'android', outputDir: 'dist' },
  inspect_apk: { apkPath: 'dist/hello.apk' },
  install_apk: { apkPath: 'dist/hello.apk', confirmToken: 'a'.repeat(32) },
  uninstall_apk: { packageName: 'com.example.hello', confirmToken: 'a'.repeat(32) },
  scaffold_windows_project: { sourceDir: 'windows', appName: 'Hello' },
  build_windows_executable: { sourceDir: 'windows', outputDir: 'dist', appName: 'Hello' },
  run_windows_executable: { exePath: 'dist/Hello.exe', confirmToken: 'a'.repeat(32) },
  install_windows_app: { exePath: 'dist/Hello.exe', appName: 'Hello', confirmToken: 'a'.repeat(32) },
  uninstall_windows_app: { appName: 'Hello', confirmToken: 'a'.repeat(32) },
  scaffold_macos_project: { projectDir: 'mac', appName: 'Hello' },
  build_macos_app: { projectDir: 'mac', outputDir: 'dist', appName: 'Hello' },
  inspect_macos_app: { appPath: 'dist/Hello.app' },
  install_macos_app: { appPath: 'dist/Hello.app', confirmToken: 'a'.repeat(32) },
  uninstall_macos_app: { appName: 'Hello', confirmToken: 'a'.repeat(32) },
  install_ubuntu_script: { scriptPath: 'hello.sh', confirmToken: 'a'.repeat(32) },
  uninstall_ubuntu_script: { scriptName: 'hello', confirmToken: 'a'.repeat(32) },
  install_desktop_entry: { desktopFilePath: 'hello.desktop', confirmToken: 'a'.repeat(32) },
  uninstall_desktop_entry: { desktopName: 'hello.desktop', confirmToken: 'a'.repeat(32) }
};

describe('tool JSON schemas', () => {
  it.each(Object.keys(validInputs))('exposes %s with valid input and output schemas', (name) => {
    const definition = toolDefinitions.find((entry) => entry.name === name);
    expect(definition).toBeDefined();
    const validate = ajv.compile(definition!.inputSchema);
    expect(validate(validInputs[name])).toBe(true);
    const required = (definition!.inputSchema.required as string[] | undefined) ?? [];
    if (required.length > 0) {
      const invalid = { ...validInputs[name] };
      delete invalid[required[0]];
      expect(validate(invalid)).toBe(false);
    }
    expect(() => ajv.compile(definition!.outputSchema)).not.toThrow();
  });

  it('preserves required success fields in output schemas', () => {
    const definition = toolDefinitions.find((entry) => entry.name === 'build_deb');
    expect(definition?.outputSchema.required).toEqual(expect.arrayContaining(['debPath', 'changesPath', 'buildLog']));
    const validate = ajv.compile(definition!.outputSchema);
    expect(validate({})).toBe(false);
  });

  it('validates the semantic error contract', () => {
    const validate = ajv.compile(errorContractJsonSchema);
    expect(validate({
      error: 'failed',
      log_excerpt: 'log',
      suggested_fix: 'fix',
      next_actions: ['retry']
    })).toBe(true);
    expect(validate({
      error: 'failed',
      log_excerpt: 'log',
      suggested_fix: 'fix',
      next_actions: []
    })).toBe(false);
  });
});
