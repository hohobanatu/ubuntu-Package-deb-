import path from 'node:path';
import fs from 'node:fs/promises';
import { failure } from '../shared/errors.js';
import type { ToolContext } from '../shared/types.js';
import { changedFiles, snapshotFiles } from './artifacts.js';
import { artifactHashes } from './integrity.js';
import { consumePlatformElevation } from './platformElevation.js';
import {
  combinedLog,
  commandFailure,
  createPlatformProgress,
  fileExists,
  findFilesWithExtension,
  javaString,
  requireAndroidPackage,
  requireAppName,
  writeIfMissing,
  xmlEscape
} from './platformUtils.js';
import { assertFile, ensureDirectory, resolveWorkspacePath } from './paths.js';
import { commandWithNetworkIsolation, runCommand } from './process.js';
import type { ToolServices } from './tools.js';

export interface ScaffoldAndroidInput {
  projectDir: string;
  packageName: string;
  appName: string;
  version: string;
  versionCode: number;
  minSdk?: number;
  targetSdk?: number;
}

export interface BuildApkInput {
  projectDir: string;
  outputDir: string;
  variant?: string;
  allowNetwork?: boolean;
}

export interface InspectApkInput {
  apkPath: string;
}

export interface InstallApkInput {
  apkPath: string;
  confirmToken: string;
}

export interface UninstallApkInput {
  packageName: string;
  confirmToken: string;
}

function androidManifest(packageName: string, appName: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <application\n        android:allowBackup="true"\n        android:icon="@drawable/ic_launcher"\n        android:label="@string/app_name"\n        android:theme="@android:style/Theme.Material.Light.NoActionBar">\n        <activity\n            android:name=".MainActivity"\n            android:exported="true">\n            <intent-filter>\n                <action android:name="android.intent.action.MAIN" />\n                <category android:name="android.intent.category.LAUNCHER" />\n            </intent-filter>\n        </activity>\n    </application>\n</manifest>\n`;
}

function mainActivity(packageName: string, appName: string): string {
  return `package ${packageName};\n\nimport android.app.Activity;\nimport android.os.Bundle;\nimport android.widget.TextView;\n\npublic class MainActivity extends Activity {\n    @Override\n    public void onCreate(Bundle state) {\n        super.onCreate(state);\n        TextView view = new TextView(this);\n        view.setText("${javaString(appName)}");\n        setContentView(view);\n    }\n}\n`;
}

export async function scaffoldAndroidProject(input: ScaffoldAndroidInput, context: ToolContext): Promise<Record<string, unknown>> {
  const packageName = requireAndroidPackage(input.packageName);
  const appName = requireAppName(input.appName);
  if (!input.version || /[\r\n]/.test(input.version) || !Number.isInteger(input.versionCode) || input.versionCode < 1) {
    throw failure('Android version and versionCode are not valid.', {
      suggestedFix: 'Provide a single-line version and a positive integer versionCode.',
      nextActions: ['Correct the Android scaffold input', 'Retry scaffolding']
    });
  }
  const minSdk = input.minSdk ?? 33;
  const targetSdk = input.targetSdk ?? 34;
  if (minSdk < 33 || targetSdk < minSdk || targetSdk > 35) {
    throw failure('Android SDK levels must support Android 13+ and targetSdk must not be lower than minSdk.', {
      suggestedFix: 'Use minSdk 33 or newer and a targetSdk between minSdk and 35.',
      nextActions: ['Correct minSdk or targetSdk', 'Retry scaffolding']
    });
  }
  const projectDir = resolveWorkspacePath(context.workspaceRoot, input.projectDir);
  await ensureDirectory(projectDir);
  const packagePath = packageName.replace(/\./g, path.sep);
  const files: Array<[string, string, number?]> = [
    ['settings.gradle', `pluginManagement {\n    repositories {\n        google()\n        mavenCentral()\n        gradlePluginPortal()\n    }\n}\ndependencyResolutionManagement {\n    repositories {\n        google()\n        mavenCentral()\n    }\n}\nrootProject.name = "${appName}"\ninclude ':app'\n`],
    ['build.gradle', `plugins {\n    id 'com.android.application' version '8.5.2' apply false\n}\n`],
    ['gradle.properties', 'org.gradle.jvmargs=-Xmx2g -Dfile.encoding=UTF-8\nandroid.useAndroidX=true\n'],
    ['app/build.gradle', `plugins {\n    id 'com.android.application'\n}\n\nandroid {\n    namespace '${packageName}'\n    compileSdk ${targetSdk}\n\n    defaultConfig {\n        applicationId '${packageName}'\n        minSdk ${minSdk}\n        targetSdk ${targetSdk}\n        versionCode ${input.versionCode}\n        versionName '${javaString(input.version)}'\n    }\n}\n`],
    ['app/src/main/AndroidManifest.xml', androidManifest(packageName, appName)],
    [`app/src/main/java/${packagePath}/MainActivity.java`, mainActivity(packageName, appName)],
    ['app/src/main/res/values/strings.xml', `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <string name="app_name">${xmlEscape(appName)}</string>\n</resources>\n`],
    ['app/src/main/res/drawable/ic_launcher.xml', `<?xml version="1.0" encoding="utf-8"?>\n<vector xmlns:android="http://schemas.android.com/apk/res/android"\n    android:width="48dp"\n    android:height="48dp"\n    android:viewportWidth="48"\n    android:viewportHeight="48">\n    <path\n        android:fillColor="#3568B8"\n        android:pathData="M4,4h40v40h-40z" />\n    <path\n        android:fillColor="#FFFFFF"\n        android:pathData="M14,14h20v20h-20z" />\n</vector>\n`]
  ];
  const generatedFiles: string[] = [];
  for (const [relative, content, mode] of files) {
    if (await writeIfMissing(path.join(projectDir, relative), content, mode)) {
      generatedFiles.push(relative);
    }
  }
  return {
    projectDir,
    generatedFiles,
    minSdk,
    targetSdk,
    successMessage: `Android project ${appName} is ready for an Android 13+ build.`
  };
}

export async function buildApk(input: BuildApkInput, context: ToolContext): Promise<Record<string, unknown>> {
  const projectDir = resolveWorkspacePath(context.workspaceRoot, input.projectDir);
  const outputDir = resolveWorkspacePath(context.workspaceRoot, input.outputDir);
  await ensureDirectory(outputDir);
  const variant = input.variant ?? 'debug';
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(variant)) {
    throw failure('Gradle variant is not valid.', { suggestedFix: 'Use a variant such as debug or release.' });
  }
  const wrapper = path.join(projectDir, 'gradlew');
  const hasWrapper = await fileExists(wrapper);
  const hasGradleProject = hasWrapper || await fileExists(path.join(projectDir, 'build.gradle')) || await fileExists(path.join(projectDir, 'settings.gradle'));
  if (!hasGradleProject) {
    throw failure('No Gradle Android project was found.', {
      suggestedFix: 'Run scaffold_android_project or select an existing Gradle project.',
      nextActions: ['Create a Gradle project', 'Retry build_apk']
    });
  }
  const apkSnapshot = await snapshotFiles(await findFilesWithExtension(projectDir, '.apk'));
  const outputApkSnapshot = await snapshotFiles(await findFilesWithExtension(outputDir, '.apk'));
  const task = `assemble${variant.charAt(0).toUpperCase()}${variant.slice(1)}`;
  const command = hasWrapper ? 'sh' : 'gradle';
  const args = hasWrapper ? [wrapper, task] : [task];
  const isolated = await commandWithNetworkIsolation(command, args, input.allowNetwork ?? context.allowNetwork, projectDir);
  const result = await runCommand(isolated.command, isolated.args, {
    cwd: projectDir,
    env: isolated.env,
    timeoutMs: 20 * 60 * 1000,
    signal: context.signal
  }).catch((error) => {
    throw failure('Unable to run the Android Gradle build.', {
      logExcerpt: error instanceof Error ? error.message : String(error),
      suggestedFix: 'Install a JDK, Gradle, and the Android SDK, or provide a Gradle wrapper.',
      nextActions: ['Install Android build prerequisites', 'Retry build_apk']
    });
  });
  const log = combinedLog(result);
  if (result.exitCode !== 0 || result.timedOut || result.cancelled) {
    throw commandFailure(result.cancelled ? 'APK build was cancelled.' : 'APK build failed.', result, 'Inspect the Gradle output and Android SDK configuration.', ['Correct the Gradle project', 'Retry build_apk']);
  }
  const candidates = await findFilesWithExtension(projectDir, '.apk');
  const outputCandidates = await findFilesWithExtension(outputDir, '.apk');
  const changed = [...new Set([
    ...await changedFiles(candidates, apkSnapshot),
    ...await changedFiles(outputCandidates, outputApkSnapshot)
  ])];
  const candidate = changed.find((candidatePath) => path.dirname(candidatePath) !== outputDir) ?? changed[0];
  if (!candidate) {
    throw failure('Gradle completed but no new or updated APK was produced.', {
      logExcerpt: log,
      suggestedFix: 'Check the Gradle variant and Android application configuration, and remove stale APK outputs.',
      nextActions: ['Inspect the Gradle output', 'Clean stale APKs', 'Retry build_apk']
    });
  }
  const apkPath = path.join(outputDir, path.basename(candidate));
  if (path.resolve(candidate) !== path.resolve(apkPath)) {
    await fs.copyFile(candidate, apkPath);
  }
  const sha256 = await artifactHashes({ apk: apkPath });
  return { apkPath, buildLog: log, sha256, variant, successMessage: `APK built successfully: ${path.basename(apkPath)}` };
}

export async function inspectApk(input: InspectApkInput, context: ToolContext): Promise<Record<string, unknown>> {
  const apkPath = resolveWorkspacePath(context.workspaceRoot, input.apkPath);
  await assertFile(apkPath, 'APK file');
  const result = await runCommand('aapt2', ['dump', 'badging', apkPath], {
    cwd: path.dirname(apkPath),
    timeoutMs: 60000,
    signal: context.signal
  }).catch((error) => {
    throw failure('Unable to inspect the APK with aapt2.', {
      logExcerpt: error instanceof Error ? error.message : String(error),
      suggestedFix: 'Install Android SDK build-tools so aapt2 is available on PATH.',
      nextActions: ['Install aapt2', 'Retry inspect_apk']
    });
  });
  const output = [result.stdout, result.stderr].filter(Boolean).join('\n');
  if (result.exitCode !== 0 || result.timedOut || result.cancelled) {
    throw commandFailure('APK inspection failed.', result, 'Check that the file is a valid APK and aapt2 is installed.', ['Retry with a valid APK']);
  }
  const packageName = output.match(/^package:\s+name=['\"]([^'\"]+)['\"]/m)?.[1] ?? '';
  const versionCode = output.match(/^package:.*versionCode=['\"]([^'\"]+)['\"]/m)?.[1] ?? '';
  const versionName = output.match(/^package:.*versionName=['\"]([^'\"]+)['\"]/m)?.[1] ?? '';
  const minSdk = output.match(/^sdkVersion:['\"]([^'\"]+)['\"]/m)?.[1] ?? '';
  const targetSdk = output.match(/^targetSdkVersion:['\"]([^'\"]+)['\"]/m)?.[1] ?? '';
  const passed = Boolean(packageName);
  const outputResult: Record<string, unknown> = {
    passed,
    packageName,
    versionName,
    versionCode,
    minSdk,
    targetSdk,
    supportsAndroid13: minSdk !== '' && Number(minSdk) <= 33,
    rawOutput: output.slice(-12000)
  };
  if (passed) {
    outputResult.successMessage = `APK inspected successfully: ${packageName}`;
  } else {
    outputResult.diagnosis = {
      rootCause: 'aapt2 did not report an Android package identity.',
      suggestedFix: 'Provide a valid APK with a readable manifest.',
      nextActions: ['Check the APK file', 'Retry inspect_apk']
    };
  }
  return outputResult;
}

async function adb(args: string[], context: ToolContext, cwd: string) {
  return runCommand('adb', args, { cwd, timeoutMs: 2 * 60 * 1000, signal: context.signal });
}

async function requireAndroidDevice(context: ToolContext, cwd: string): Promise<number> {
  const state = await adb(['get-state'], context, cwd).catch((error) => {
    throw failure('Unable to connect to an Android device with adb.', {
      logExcerpt: error instanceof Error ? error.message : String(error),
      suggestedFix: 'Install adb, connect a device or emulator, and authorize USB debugging.',
      nextActions: ['Install Android platform-tools', 'Connect and authorize a device', 'Retry the operation']
    });
  });
  if (state.exitCode !== 0 || state.stdout.trim() !== 'device') {
    throw failure('No authorized Android device is available.', {
      logExcerpt: combinedLog(state),
      suggestedFix: 'Connect a device or start an Android 13+ emulator and authorize adb.',
      nextActions: ['Check adb devices', 'Authorize USB debugging', 'Retry the operation']
    });
  }
  const sdkResult = await adb(['shell', 'getprop', 'ro.build.version.sdk'], context, cwd);
  const sdk = Number(sdkResult.stdout.trim());
  if (sdkResult.exitCode !== 0 || !Number.isInteger(sdk)) {
    throw failure('Unable to determine the Android device SDK level.', {
      logExcerpt: combinedLog(sdkResult),
      suggestedFix: 'Check the connected device and adb shell access.',
      nextActions: ['Retry with an authorized Android device']
    });
  }
  if (sdk < 33) {
    throw failure(`Android 13+ is required; the connected device reports SDK ${sdk}.`, {
      suggestedFix: 'Use an Android 13 (SDK 33) or newer device or emulator.',
      nextActions: ['Select a newer device', 'Retry install_apk']
    });
  }
  return sdk;
}

export async function installApk(input: InstallApkInput, context: ToolContext, services: ToolServices): Promise<Record<string, unknown>> {
  const prepared = await consumePlatformElevation({ operation: 'install_apk', target: input.apkPath, token: input.confirmToken }, context.workspaceRoot, services.elevation);
  const apkPath = prepared.target;
  const inspection = await inspectApk({ apkPath }, context);
  if (!inspection.passed || typeof inspection.packageName !== 'string' || !inspection.packageName) {
    throw failure('The APK must be inspected successfully before installation.', {
      suggestedFix: 'Correct the APK and retry inspect_apk.',
      nextActions: ['Inspect the APK', 'Request a new confirmation token']
    });
  }
  const packageName = inspection.packageName;
  await requireAndroidDevice(context, path.dirname(apkPath));
  const progress = createPlatformProgress(context, 'adb', packageName);
  await progress.push(0, 'Preparing', 'Preparing APK installation');
  await progress.push(20, 'Connecting', 'Connecting to the Android device');
  await progress.push(40, 'Transferring', 'Transferring the APK to the device');
  let chain = Promise.resolve();
  const onLine = (line: string): void => {
    if (/performing|installing/i.test(line)) {
      chain = chain.then(() => progress.push(60, 'Installing', line));
    } else if (/success/i.test(line)) {
      chain = chain.then(() => progress.push(80, 'Verifying', 'ADB reported a successful install'));
    }
  };
  const result = await runCommand('adb', ['install', '-r', apkPath], {
    cwd: path.dirname(apkPath),
    timeoutMs: 5 * 60 * 1000,
    signal: context.signal,
    onStdoutLine: onLine,
    onStderrLine: onLine
  });
  await progress.flush();
  await chain;
  const log = combinedLog(result);
  if (result.exitCode !== 0 || result.timedOut || result.cancelled || /failure/i.test(log)) {
    throw commandFailure(result.cancelled ? 'APK installation was cancelled.' : 'APK installation failed.', result, 'Inspect the adb error and device state.', ['Check Android device authorization', 'Retry with a new confirmation token']);
  }
  await progress.push(90, 'Verifying', 'Verifying the installed package');
  const installed = await adb(['shell', 'pm', 'path', packageName], context, path.dirname(apkPath));
  const installedPath = installed.stdout.trim();
  const pathNotFound = /not found|unknown package|does not exist/i.test(installedPath);
  if (installed.exitCode !== 0 || !installedPath.startsWith('package:') || pathNotFound) {
    throw failure('The APK was not found after adb installation.', {
      logExcerpt: combinedLog(installed),
      suggestedFix: 'Check the device package state and adb output.',
      nextActions: ['Inspect adb shell pm path', 'Retry installation']
    });
  }
  await progress.push(100, 'Installed', `${packageName} installed successfully`);
  return {
    installed: true,
    packageName,
    finalPercent: 100,
    installLog: log,
    progressEvents: progress.collector.events,
    successMessage: `APK ${packageName} installed successfully on the Android device.`
  };
}

export async function uninstallApk(input: UninstallApkInput, context: ToolContext, services: ToolServices): Promise<Record<string, unknown>> {
  const packageName = requireAndroidPackage(input.packageName);
  await consumePlatformElevation({ operation: 'uninstall_apk', target: packageName, token: input.confirmToken }, context.workspaceRoot, services.elevation);
  const progress = createPlatformProgress(context, 'adb', packageName);
  await progress.push(0, 'Preparing', `Preparing to remove ${packageName}`);
  await progress.push(20, 'Connecting', 'Connecting to the Android device');
  await progress.push(40, 'Removing', 'Requesting package removal from the device');
  const result = await runCommand('adb', ['uninstall', packageName], {
    cwd: context.workspaceRoot,
    timeoutMs: 2 * 60 * 1000,
    signal: context.signal
  });
  await progress.push(60, 'Verifying', 'Checking the device package state');
  const log = combinedLog(result);
  const pathResult = await adb(['shell', 'pm', 'path', packageName], context, context.workspaceRoot);
  const pathLog = combinedLog(pathResult);
  const notFound = /not found|unknown package|does not exist/i.test(pathLog);
  const absent = (pathResult.exitCode === 0 && !pathResult.stdout.trim()) || notFound;
  if (pathResult.exitCode !== 0 && !notFound) {
    throw failure('Unable to verify Android package removal.', {
      logExcerpt: pathLog,
      suggestedFix: 'Check adb device connectivity and the package name.',
      nextActions: ['Run adb devices', 'Retry with a new confirmation token']
    });
  }
  if ((result.exitCode !== 0 || /failure/i.test(log)) && !absent) {
    throw commandFailure('Android package removal failed.', result, 'Inspect the adb uninstall error.', ['Check the device and package name', 'Retry with a new confirmation token']);
  }
  if (!absent) {
    throw failure('The Android package is still present after removal.', {
      logExcerpt: combinedLog(pathResult),
      suggestedFix: 'Inspect the device package state and retry removal.',
      nextActions: ['Run adb shell pm path', 'Request a new confirmation token']
    });
  }
  await progress.push(80, 'Finalizing', 'Android package removal verified');
  await progress.push(100, 'Removed', `${packageName} removed successfully`);
  return { removed: true, log: [log, combinedLog(pathResult)].filter(Boolean).join('\n'), progressEvents: progress.collector.events, successMessage: `Android package ${packageName} removed successfully.` };
}
