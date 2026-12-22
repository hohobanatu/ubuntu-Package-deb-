import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const coreTools = [
  'scaffold_debian_package',
  'build_deb',
  'lint_deb',
  'install_deb',
  'uninstall_deb',
  'run_autopkgtest',
  'piuparts_validate',
  'diagnose_failure'
];
const transport = new StdioClientTransport({
  command: process.execPath,
  args: ['dist/server/index.js'],
  cwd: process.cwd(),
  env: { ...getDefaultEnvironment(), UBUNTU_DEB_WORKSPACE: process.cwd() },
  stderr: 'pipe'
});
const client = new Client({ name: 'ubuntu-deb-builder-smoke', version: '1.0.0' }, { capabilities: {} });
try {
  await client.connect(transport);
  const tools = await client.listTools();
  for (const name of coreTools) {
    assert.ok(tools.tools.some((tool) => tool.name === name), `Missing tool ${name}`);
  }
  const result = await client.callTool({
    name: 'diagnose_failure',
    arguments: { log: 'E: hello: missing-description (No description)', tool: 'lint' }
  });
  const diagnosis = result.structuredContent ?? JSON.parse(result.content[0].text);
  assert.match(diagnosis.rootCause, /missing-description/);
  assert.ok(diagnosis.suggestedFix.length > 0);
  assert.ok(diagnosis.nextActions.length > 0);
  console.log(`MCP smoke test passed with ${tools.tools.length} tools.`);
} finally {
  await client.close();
}
