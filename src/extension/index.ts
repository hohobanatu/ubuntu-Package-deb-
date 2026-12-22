import * as vscode from 'vscode';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';

interface McpResult {
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: unknown;
  isError?: boolean;
}

interface ToolOutcome {
  value: Record<string, unknown>;
  isError: boolean;
}

interface ActiveOperation {
  name: string;
  controller: AbortController;
  args: Record<string, unknown>;
}

let extensionContext: vscode.ExtensionContext | undefined;
let panel: vscode.WebviewView | undefined;
let client: Client | undefined;
let activeOperation: ActiveOperation | undefined;

const allowedInputs: Record<string, string[]> = {
  scaffold: ['sourceDir', 'packageName', 'version', 'maintainer', 'description', 'depends'],
  build: ['sourceDir', 'outputDir', 'allowNetwork'],
  lint: ['changesPath', 'pedantic', 'allowNetwork'],
  autopkgtest: ['sourceDir', 'testName', 'runner', 'virtServer'],
  diagnose: ['log', 'tool'],
  validate: ['sourceDir', 'outputDir', 'basetgz', 'testName', 'pedantic', 'allowNetwork', 'installSmokeTest', 'runner', 'virtServer'],
  install: ['debPath'],
  uninstall: ['packageName'],
  piuparts: ['debPath', 'basetgz']
};

function post(message: Record<string, unknown>): void {
  void panel?.webview.postMessage(message);
}

function sanitizeForUi(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeForUi(entry));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !/token|password|secret|credential/i.test(key))
        .map(([key, entry]) => [key, sanitizeForUi(entry)])
    );
  }
  return value;
}

function parseOutcome(result: McpResult): ToolOutcome {
  let value: unknown = result.structuredContent;
  if (value === undefined) {
    const text = result.content?.find((entry) => entry.type === 'text')?.text;
    if (text) {
      try {
        value = JSON.parse(text);
      } catch {
        value = { text };
      }
    }
  }
  return {
    value: value && typeof value === 'object' ? value as Record<string, unknown> : { text: String(value ?? '') },
    isError: Boolean(result.isError)
  };
}

function pickInputs(action: string, inputs: Record<string, unknown>): Record<string, unknown> {
  const allowed = allowedInputs[action] ?? [];
  return Object.fromEntries(allowed.filter((key) => inputs[key] !== undefined).map((key) => [key, inputs[key]]));
}

async function ensureClient(): Promise<Client> {
  if (client) {
    return client;
  }
  if (!extensionContext) {
    throw new Error('Extension is not active.');
  }
  const configuration = vscode.workspace.getConfiguration('ubuntuDebBuilder');
  const command = configuration.get<string>('serverCommand', 'node');
  const configuredRoot = configuration.get<string>('workspaceRoot', '');
  const workspaceRoot = configuredRoot || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd();
  const serverPath = extensionContext.asAbsolutePath(path.join('dist', 'server', 'index.js'));
  const transport = new StdioClientTransport({
    command,
    args: [serverPath],
    cwd: workspaceRoot,
    env: {
      ...getDefaultEnvironment(),
      UBUNTU_DEB_WORKSPACE: workspaceRoot,
      UBUNTU_DEB_ALLOW_NETWORK: configuration.get<boolean>('allowNetwork', false) ? '1' : '0'
    },
    stderr: 'pipe'
  });
  transport.stderr?.on('data', (chunk: Buffer) => {
    post({ type: 'log', severity: 'error', text: chunk.toString('utf8') });
  });
  const mcpClient = new Client(
    { name: 'ubuntu-deb-builder-vscode', version: '0.2.0' },
    { capabilities: {} }
  );
  await mcpClient.connect(transport);
  client = mcpClient;
  return client;
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  track = true
): Promise<ToolOutcome> {
  const mcpClient = await ensureClient();
  const controller = new AbortController();
  if (track) {
    if (activeOperation) {
      return { value: { error: 'Another operation is already running.' }, isError: true };
    }
    activeOperation = { name, controller, args };
  }
  post({ type: 'status', text: track ? `Running ${name}` : 'Requesting confirmation' });
  try {
    const result = await mcpClient.callTool(
      { name, arguments: args },
      CallToolResultSchema,
      {
        signal: controller.signal,
        timeout: 30 * 60 * 1000,
        resetTimeoutOnProgress: true,
        onprogress: (progress) => {
          post({
            type: 'progress',
            percent: progress.progress,
            total: progress.total ?? 100,
            message: progress.message ?? ''
          });
        }
      }
    ) as unknown as McpResult;
    const outcome = parseOutcome(result);
    if (name !== 'request_elevation') {
      post({
        type: 'log',
        severity: outcome.isError ? 'error' : 'info',
        text: JSON.stringify(sanitizeForUi(outcome.value), null, 2)
      });
    }
    post({ type: 'status', text: outcome.isError ? `${name} failed` : `${name} completed` });
    return outcome;
  } catch (error) {
    const cancelled = controller.signal.aborted;
    const message = error instanceof Error ? error.message : String(error);
    post({
      type: 'log',
      severity: cancelled ? 'warning' : 'error',
      text: cancelled ? `${name} cancelled` : message
    });
    post({ type: 'status', text: cancelled ? `${name} cancelled` : `${name} failed` });
    return { value: { error: message }, isError: true };
  } finally {
    if (track && activeOperation?.controller === controller) {
      activeOperation = undefined;
    }
  }
}

async function requestConfirmation(
  operation: 'install' | 'uninstall' | 'piuparts',
  target: string,
  basetgz?: string
): Promise<string | undefined> {
  const args: Record<string, unknown> = { operation, target };
  if (basetgz) {
    args.basetgz = basetgz;
  }
  const outcome = await callTool('request_elevation', args, false);
  if (outcome.isError) {
    post({ type: 'log', severity: 'error', text: JSON.stringify(outcome.value, null, 2) });
    return undefined;
  }
  const token = outcome.value.confirmationToken;
  if (typeof token !== 'string') {
    return undefined;
  }
  const command = String(outcome.value.command ?? `${operation} ${target}`);
  const choice = await vscode.window.showWarningMessage(
    `This will run ${command}. Continue?`,
    { modal: true },
    'Allow'
  );
  if (choice !== 'Allow') {
    post({ type: 'log', severity: 'warning', text: 'Privileged operation cancelled by user.' });
    return undefined;
  }
  return token;
}

async function runInstall(debPath: string): Promise<void> {
  const token = await requestConfirmation('install', debPath);
  if (token) {
    await callTool('install_deb', { debPath, confirmToken: token });
  }
}

async function runUninstall(packageName: string): Promise<void> {
  const token = await requestConfirmation('uninstall', packageName);
  if (token) {
    await callTool('uninstall_deb', { packageName, confirmToken: token });
  }
}

async function runPiuparts(debPath: string, basetgz: string): Promise<void> {
  const token = await requestConfirmation('piuparts', debPath, basetgz);
  if (token) {
    await callTool('piuparts_validate', { debPath, basetgz, confirmToken: token });
  }
}

async function runValidate(inputs: Record<string, unknown>): Promise<void> {
  let args = pickInputs('validate', inputs);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const outcome = await callTool('validate_package', args);
    const gates = Array.isArray(outcome.value.gates) ? outcome.value.gates as Array<Record<string, unknown>> : [];
    const piupartsGate = gates.find((gate) => gate.gate === 'piuparts' && (gate.details as Record<string, unknown>)?.confirmationRequired);
    if (piupartsGate) {
      const debPath = String(outcome.value.debPath ?? '');
      const basetgz = String(args.basetgz ?? '');
      if (!debPath || !basetgz) {
        post({ type: 'log', severity: 'error', text: 'Validation did not produce the paths required for piuparts confirmation.' });
        return;
      }
      const token = await requestConfirmation('piuparts', debPath, basetgz);
      if (!token) {
        return;
      }
      args = { ...args, confirmToken: token };
      continue;
    }
    const smokeGate = gates.find((gate) => gate.gate === 'install-smoke-test' && (gate.details as Record<string, unknown>)?.confirmationRequired);
    if (smokeGate) {
      const debPath = String(outcome.value.debPath ?? '');
      const packageName = path.basename(debPath).split('_')[0];
      if (!debPath || !packageName) {
        return;
      }
      const installToken = await requestConfirmation('install', debPath);
      const uninstallToken = installToken ? await requestConfirmation('uninstall', packageName) : undefined;
      if (!installToken || !uninstallToken) {
        return;
      }
      args = { ...args, installConfirmToken: installToken, uninstallConfirmToken: uninstallToken };
      continue;
    }
    return;
  }
  post({ type: 'log', severity: 'warning', text: 'Validation required too many confirmation rounds.' });
}

async function runAction(action: string, inputs: Record<string, unknown>): Promise<void> {
  switch (action) {
    case 'scaffold':
      await callTool('scaffold_debian_package', pickInputs(action, inputs));
      break;
    case 'build':
      await callTool('build_deb', pickInputs(action, inputs));
      break;
    case 'lint':
      await callTool('lint_deb', pickInputs(action, inputs));
      break;
    case 'autopkgtest':
      await callTool('run_autopkgtest', pickInputs(action, inputs));
      break;
    case 'audit':
      await callTool('audit_log', { limit: 50 });
      break;
    case 'diagnose':
      await callTool('diagnose_failure', pickInputs(action, inputs));
      break;
    case 'validate':
      await runValidate(inputs);
      break;
    case 'install':
      await runInstall(String(inputs.debPath ?? ''));
      break;
    case 'uninstall':
      await runUninstall(String(inputs.packageName ?? ''));
      break;
    case 'piuparts':
      await runPiuparts(String(inputs.debPath ?? ''), String(inputs.basetgz ?? ''));
      break;
    default:
      post({ type: 'log', severity: 'warning', text: `Unsupported action: ${action}` });
  }
}

async function cancelActive(): Promise<void> {
  const operation = activeOperation;
  if (!operation) {
    post({ type: 'log', severity: 'info', text: 'No operation is running.' });
    return;
  }
  operation.controller.abort();
  post({ type: 'status', text: `Cancelling ${operation.name}` });
  if (operation.name === 'install_deb') {
    const debPath = String(operation.args.debPath ?? '');
    const packageName = path.basename(debPath).split('_')[0];
    const choice = await vscode.window.showWarningMessage(
      `Installation was cancelled. Purge ${packageName || 'the package'} to roll back?`,
      { modal: true },
      'Rollback',
      'Keep'
    );
    if (choice === 'Rollback' && packageName) {
      await runUninstall(packageName);
    }
  }
}

async function handleChat(message: string, inputs: Record<string, unknown>): Promise<void> {
  const routeOutcome = await callTool('route_package_task', { task: message }, false);
  if (routeOutcome.isError) {
    post({ type: 'log', severity: 'error', text: JSON.stringify(sanitizeForUi(routeOutcome.value), null, 2) });
    return;
  }
  if (routeOutcome.value.flowType !== 'deb') {
    post({
      type: 'log',
      severity: 'info',
      text: `Router selected ${String(routeOutcome.value.platform)} / ${String(routeOutcome.value.flowType)}. Use the MCP tools in the returned plan for this platform; the Ubuntu Deb Builder form only executes Debian flows.`
    });
    return;
  }
  const normalized = message.toLowerCase();
  if (normalized.includes('scaffold')) {
    await runAction('scaffold', inputs);
  } else if (normalized.includes('uninstall') || normalized.includes('remove') || normalized.includes('purge')) {
    await runAction('uninstall', inputs);
  } else if (normalized.includes('install')) {
    await runAction('install', inputs);
  } else if (normalized.includes('piuparts')) {
    await runAction('piuparts', inputs);
  } else if (normalized.includes('lint')) {
    await runAction('lint', inputs);
  } else if (normalized.includes('test') || normalized.includes('autopkgtest')) {
    await runAction('autopkgtest', inputs);
  } else if (normalized.includes('build')) {
    await runAction('build', inputs);
  } else if (normalized.includes('audit')) {
    await runAction('audit', inputs);
  } else if (normalized.includes('diagnose') || normalized.includes('why did')) {
    await runAction('diagnose', { ...inputs, log: inputs.log || message, tool: inputs.tool || 'build' });
  } else {
    post({
      type: 'log',
      severity: 'info',
      text: 'Supported requests: scaffold, build, lint, autopkgtest, audit, piuparts, install, uninstall, validate, and diagnose.'
    });
  }
}

function webviewHtml(): string {
  const nonce = randomBytes(16).toString('base64');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Ubuntu Deb Builder</title>
<style>
body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:12px}
label{display:block;margin-top:8px;font-size:12px}input,select,textarea{width:100%;box-sizing:border-box;margin-top:3px;background:var(--vscode-input-background);color:var(--vscode-input-foreground);border:1px solid var(--vscode-input-border);padding:4px}
button{margin:6px 4px 0 0;padding:5px 8px;background:var(--vscode-button-background);color:var(--vscode-button-foreground);border:0;cursor:pointer}
button.secondary{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}
progress{width:100%;height:18px;margin-top:12px}#status{min-height:20px;margin-top:6px;font-weight:600}
details{margin-top:12px}#log{max-height:260px;overflow:auto;background:var(--vscode-editor-background);padding:6px;font-family:var(--vscode-editor-font-family);font-size:11px;white-space:pre-wrap}
.log-entry{margin-bottom:4px}.log-entry.error{color:var(--vscode-errorForeground)}.log-entry.warning{color:var(--vscode-editorWarning-foreground)}
.chat{display:flex;gap:4px;margin-top:12px}.chat input{flex:1}
</style>
</head>
<body>
<h3>Ubuntu Deb Builder</h3>
<label>Source directory<input id="sourceDir" placeholder="workspace/hello"></label>
<label>Output directory<input id="outputDir" placeholder="workspace/dist"></label>
<label>Package name<input id="packageName" placeholder="hello"></label>
<label>Version<input id="version" placeholder="1.0"></label>
<label>Maintainer<input id="maintainer" placeholder="Name <name@example.com>"></label>
<label>Description<input id="description" placeholder="Hello world package"></label>
<label>Dependencies (comma separated)<input id="depends" placeholder=""></label>
<label>.changes path<input id="changesPath" placeholder="workspace/dist/hello.changes"></label>
<label>.deb path<input id="debPath" placeholder="workspace/dist/hello.deb"></label>
<label>Piuparts base tarball<input id="basetgz" placeholder="workspace/piuparts-base.tgz"></label>
<label>Autopkgtest name<input id="testName" value="smoke"></label>
<label>Test runner<select id="runner"><option value="direct">direct</option><option value="autopkgtest">autopkgtest</option></select></label>
<label>Virt server<input id="virtServer" value="null"></label>
<label>Failure log<textarea id="logInput" rows="3"></textarea></label>
<label>Failure tool<select id="tool"><option value="build">build</option><option value="lint">lint</option><option value="install">install</option><option value="test">test</option></select></label>
<label><input id="pedantic" type="checkbox" style="width:auto"> Pedantic lint</label>
<label><input id="allowNetwork" type="checkbox" style="width:auto"> Allow network for this operation</label>
<label><input id="installSmokeTest" type="checkbox" style="width:auto"> Include install smoke test in validation</label>
<div>
<button data-action="scaffold">Scaffold</button>
<button data-action="build">Build</button>
<button data-action="lint">Lint</button>
<button data-action="autopkgtest">Test</button>
<button data-action="audit">Audit</button>
<button data-action="piuparts">Piuparts</button>
<button data-action="validate">Validate all</button>
<button data-action="install">Install</button>
<button data-action="uninstall">Uninstall</button>
<button data-action="diagnose">Diagnose</button>
</div>
<div class="chat"><input id="chatInput" placeholder="Ask for a package task"><button id="chatSend" class="secondary">Send</button></div>
<progress id="progress" max="100" value="0"></progress>
<div id="status">Ready</div>
<button id="cancel" class="secondary">Cancel</button>
<details open><summary>Log stream</summary>
<select id="filter"><option value="all">All severities</option><option value="error">Errors</option><option value="warning">Warnings</option><option value="info">Info</option></select>
<div id="log"></div>
</details>
<script nonce="${nonce}">
const vscode=acquireVsCodeApi();
const byId=(id)=>document.getElementById(id);
const inputs=()=>({
sourceDir:byId('sourceDir').value,outputDir:byId('outputDir').value,packageName:byId('packageName').value,
version:byId('version').value,maintainer:byId('maintainer').value,description:byId('description').value,
depends:byId('depends').value.split(',').map((entry)=>entry.trim()).filter(Boolean),changesPath:byId('changesPath').value,
debPath:byId('debPath').value,basetgz:byId('basetgz').value,testName:byId('testName').value||'smoke',runner:byId('runner').value,virtServer:byId('virtServer').value||'null',
pedantic:byId('pedantic').checked,allowNetwork:byId('allowNetwork').checked,installSmokeTest:byId('installSmokeTest').checked,
log:byId('logInput').value,tool:byId('tool').value
});
document.querySelectorAll('button[data-action]').forEach((button)=>button.addEventListener('click',()=>vscode.postMessage({type:'run',action:button.dataset.action,inputs:inputs()})));
byId('chatSend').addEventListener('click',()=>{const message=byId('chatInput').value;if(message.trim()){vscode.postMessage({type:'chat',message,inputs:inputs()});byId('chatInput').value='';}});
byId('chatInput').addEventListener('keydown',(event)=>{if(event.key==='Enter'){byId('chatSend').click();}});
byId('cancel').addEventListener('click',()=>vscode.postMessage({type:'cancel'}));
byId('filter').addEventListener('change',()=>{const filter=byId('filter').value;document.querySelectorAll('.log-entry').forEach((entry)=>{entry.style.display=filter==='all'||entry.dataset.severity===filter?'block':'none';});});
function appendLog(text,severity){const entry=document.createElement('div');entry.className='log-entry '+severity;entry.dataset.severity=severity;entry.textContent=text;byId('log').appendChild(entry);byId('log').scrollTop=byId('log').scrollHeight;byId('filter').dispatchEvent(new Event('change'));}
window.addEventListener('message',(event)=>{const message=event.data;if(message.type==='progress'){byId('progress').value=message.percent;byId('status').textContent=message.message||String(message.percent)+'%';}else if(message.type==='status'){byId('status').textContent=message.text;}else if(message.type==='log'){appendLog(message.text,message.severity||'info');}});
</script>
</body>
</html>`;
}

export function activate(context: vscode.ExtensionContext): void {
  extensionContext = context;
  const provider: vscode.WebviewViewProvider = {
    resolveWebviewView(view) {
      panel = view;
      view.webview.options = { enableScripts: true };
      view.webview.html = webviewHtml();
      view.webview.onDidReceiveMessage(async (message) => {
        try {
          if (message.type === 'run') {
            await runAction(String(message.action), message.inputs ?? {});
          } else if (message.type === 'chat') {
            await handleChat(String(message.message ?? ''), message.inputs ?? {});
          } else if (message.type === 'cancel') {
            await cancelActive();
          }
        } catch (error) {
          post({ type: 'log', severity: 'error', text: error instanceof Error ? error.message : String(error) });
        }
      });
      view.onDidDispose(() => {
        panel = undefined;
      });
    }
  };
  context.subscriptions.push(vscode.window.registerWebviewViewProvider('ubuntuDebBuilder.progress', provider));
  context.subscriptions.push(
    vscode.commands.registerCommand('ubuntuDebBuilder.open', async () => {
      await vscode.commands.executeCommand('ubuntuDebBuilder.progress.focus');
    })
  );
}

export async function deactivate(): Promise<void> {
  activeOperation?.controller.abort();
  if (client) {
    await client.close();
    client = undefined;
  }
}
