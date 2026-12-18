import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const image = `lunidex-mcp-smoke:${randomBytes(8).toString('hex')}`;
const containerName = `lunidex-mcp-smoke-${randomBytes(6).toString('hex')}`;
const testApiKey = `smoke-${randomBytes(24).toString('base64url')}`;
const mockApiPort = 3999;
const root = process.cwd();
const mockApiScript = [
  "const server = require('node:http').createServer((request, response) => {",
  "  response.setHeader('content-type', 'application/json');",
  "  if (request.method === 'GET' && request.url === '/health') { response.writeHead(200); response.end('{\"ok\":true}'); return; }",
  "  if (request.method === 'GET' && request.url === '/api/v1/me' && request.headers.authorization === `Bearer ${process.env.SMOKE_EXPECTED_API_KEY}`) {",
  "    response.writeHead(200); response.end('{\"data\":{\"account\":\"docker-smoke\"}}'); return;",
  "  }",
  "  response.writeHead(401); response.end('{\"error\":{\"code\":\"INVALID_API_KEY\",\"message\":\"Rejected synthetic key\"}}');",
  "});",
  `server.listen(${mockApiPort}, '127.0.0.1');`,
].join('\n');

function run(command: string, args: string[], allowFailure = false): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0 || allowFailure) {
        resolve(stdout.trim());
      } else {
        const safeArgs = args.map((arg) =>
          arg.startsWith('SMOKE_EXPECTED_API_KEY=')
            ? 'SMOKE_EXPECTED_API_KEY=[redacted]'
            : arg.replaceAll(testApiKey, '[redacted]'),
        );
        const safeStderr = stderr.replaceAll(testApiKey, '[redacted]');
        reject(new Error(`${command} ${safeArgs.join(' ')} failed (${code}): ${safeStderr.trim()}`));
      }
    });
  });
}

function mappedPort(output: string): number {
  const match = /127\.0\.0\.1:(\d+)/.exec(output);
  assert.ok(match, `Could not parse loopback port from docker port output: ${output}`);
  return Number(match[1]);
}

async function waitForReady(url: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (response.status === 401) return;
    } catch {
      await delay(250);
    }
  }
  throw new Error('Dockerized MCP server did not become ready within 30 seconds.');
}

async function waitForMockApi(): Promise<void> {
  const deadline = Date.now() + 10_000;
  const checkScript =
    "fetch('http://127.0.0.1:" + mockApiPort + "/health').then((response) => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1))";
  while (Date.now() < deadline) {
    try {
      await run('docker', ['exec', containerName, 'node', '--eval', checkScript]);
      return;
    } catch {
      await delay(100);
    }
  }
  throw new Error('The local mock Lunidex API did not become ready in the MCP container.');
}

function textContent(result: { content: Array<{ type: string; text?: string }> }): string {
  const item = result.content.find((content) => content.type === 'text');
  assert.ok(item?.text);
  return item.text;
}

async function main(): Promise<void> {
  let containerStarted = false;
  let client: Client | undefined;

  try {
    console.log(`Building image ${image}`);
    await run('docker', ['build', '--tag', image, '.']);

    await run('docker', [
      'run',
      '--detach',
      '--name',
      containerName,
      '--publish',
      '127.0.0.1::3001',
      '--read-only',
      '--tmpfs',
      '/tmp',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--env',
      `LUNIDEX_API_BASE_URL=http://127.0.0.1:${mockApiPort}/api/v1`,
      image,
    ]);
    containerStarted = true;

    await run('docker', [
      'exec',
      '--detach',
      '--env',
      `SMOKE_EXPECTED_API_KEY=${testApiKey}`,
      containerName,
      'node',
      '--eval',
      mockApiScript,
    ]);
    await waitForMockApi();

    const portOutput = await run('docker', ['port', containerName, '3001/tcp']);
    const endpoint = `http://127.0.0.1:${mappedPort(portOutput)}/mcp`;
    await waitForReady(endpoint);

    const unauthenticated = await fetch(endpoint, { method: 'POST' });
    assert.equal(unauthenticated.status, 401, 'HTTP endpoint must reject requests without a Bearer key.');

    client = new Client({ name: 'lunidex-docker-smoke', version: '0.1.0' });
    const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
      requestInit: { headers: { Authorization: `Bearer ${testApiKey}` } },
    });
    await client.connect(transport);

    const { tools } = await client.listTools();
    assert.equal(tools.length, 38, 'Docker image should expose all 38 Lunidex tools.');
    const toolNames = new Set(tools.map((tool) => tool.name));
    for (const name of [
      'list_binders', 'get_binder', 'create_binder', 'rename_binder',
      'add_cards_to_binder', 'set_binder_card_quantity', 'move_binder_cards', 'remove_cards_from_binder',
      'get_binder_layout', 'move_binder_card', 'set_binder_layout', 'delete_binder',
      'search_card_catalogue', 'get_card_note', 'set_card_note', 'list_wishlist', 'set_wishlist_card',
      'list_decks', 'get_deck', 'create_deck', 'rename_deck', 'delete_deck', 'set_deck_card_quantity',
      'get_sealed_alias', 'set_sealed_alias',
    ]) {
      assert.ok(toolNames.has(name), `Docker image is missing account tool ${name}.`);
    }

    const profile = await client.callTool({ name: 'get_me', arguments: {} });
    assert.equal(profile.isError ?? false, false, 'The synthetic Bearer key should pass through to the local mock API.');
    assert.equal(JSON.parse(textContent(profile)).data.account, 'docker-smoke');

    const invalid = await client.callTool({ name: 'list_cards', arguments: { limit: 101 } });
    assert.equal(invalid.isError, true, 'Invalid tool input should be rejected by schema validation.');

    const stats = await run('docker', [
      'stats',
      '--no-stream',
      '--format',
      '{{.CPUPerc}}|{{.MemUsage}}|{{.MemPerc}}',
      containerName,
    ]);
    const [cpu, memory, memoryPercent] = stats.split('|');
    assert.ok(cpu && memory && memoryPercent, `Unexpected docker stats output: ${stats}`);
    console.log(`Docker resource sample: CPU=${cpu}, RAM=${memory} (${memoryPercent})`);

    const logs = await run('docker', ['logs', containerName], true);
    assert.equal(logs.includes(testApiKey), false, 'Container logs must not include the test API key.');
    console.log('Docker smoke passed: 401 auth gate, mock-authenticated profile, 38 tools including binder and deck operations, validation, and no key in logs.');
  } finally {
    await client?.close().catch(() => undefined);
    if (containerStarted) {
      await run('docker', ['rm', '--force', containerName], true);
    }
    await run('docker', ['image', 'rm', image], true);
  }
}

await main();
