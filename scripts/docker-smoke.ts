import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const image = `lunidex-mcp-smoke:${randomBytes(8).toString('hex')}`;
const containerName = `lunidex-mcp-smoke-${randomBytes(6).toString('hex')}`;
const testApiKey = `smoke-${randomBytes(24).toString('base64url')}`;
const root = process.cwd();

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
        reject(new Error(`${command} ${args.join(' ')} failed (${code}): ${stderr.trim()}`));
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
      image,
    ]);
    containerStarted = true;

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
    assert.equal(tools.length, 13, 'Docker image should expose all 13 Lunidex tools.');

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
    console.log('Docker smoke passed: 401 auth gate, 13 tools, validation, and no key in logs.');
  } finally {
    await client?.close().catch(() => undefined);
    if (containerStarted) {
      await run('docker', ['rm', '--force', containerName], true);
    }
    await run('docker', ['image', 'rm', image], true);
  }
}

await main();
