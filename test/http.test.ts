import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import test from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { closeAfterResponseBody } from '../src/http.js';

const projectRoot = process.cwd();
const userAlphaKey = `alpha-${randomBytes(24).toString('base64url')}`;
const userBetaKey = `beta-${randomBytes(24).toString('base64url')}`;
const invalidUserKey = `invalid-${randomBytes(24).toString('base64url')}`;
const unavailableUserKey = `unavailable-${randomBytes(24).toString('base64url')}`;

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('The local HTTP test server did not bind a TCP port.'));
      } else {
        resolve(address.port);
      }
    });
  });
}

async function reservePort(): Promise<number> {
  const server = createServer();
  const port = await listen(server);
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

async function waitForServer(url: string, process: ChildProcessWithoutNullStreams): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (process.exitCode !== null) {
      throw new Error(`HTTP server exited during startup with code ${process.exitCode}.`);
    }
    try {
      const response = await fetch(url);
      if (response.status === 401) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw new Error('HTTP server did not become ready.');
}

function textContent(result: { content: Array<{ type: string; text?: string }> }): string {
  const item = result.content.find((content) => content.type === 'text');
  assert.ok(item?.text);
  return item.text;
}

test('keeps the HTTP handler alive until an SSE response body finishes', async () => {
  let handlerClosed = false;
  const encoder = new TextEncoder();
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('event: message\ndata: {"ok":true}\n\n'));
      controller.close();
    },
  });
  const response = await closeAfterResponseBody(
    new Response(source, { headers: { 'content-type': 'text/event-stream' } }),
    async () => {
      handlerClosed = true;
    },
  );

  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  assert.equal(handlerClosed, false);
  assert.match(await response.text(), /data: \{"ok":true\}/);
  assert.equal(handlerClosed, true);
});

test('closes the HTTP handler when an SSE response body is cancelled', async () => {
  let handlerClosed = false;
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('event: keepalive\n\n'));
    },
  });
  const response = await closeAfterResponseBody(
    new Response(source, { headers: { 'content-type': 'text/event-stream' } }),
    async () => {
      handlerClosed = true;
    },
  );

  await response.body?.cancel();
  assert.equal(handlerClosed, true);
});

test('serves authenticated, isolated Streamable HTTP requests and rejects invalid credentials and origins', async () => {
  const apiRequests: Array<{ path: string; authorization?: string }> = [];
  const countMeRequests = (apiKey: string): number =>
    apiRequests.filter(
      (request) => request.path === '/api/v1/me' && request.authorization === `Bearer ${apiKey}`,
    ).length;
  const waitForMeRequests = async (apiKey: string, expectedCount: number): Promise<void> => {
    const deadline = Date.now() + 5_000;
    while (countMeRequests(apiKey) < expectedCount && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(countMeRequests(apiKey), expectedCount);
  };
  const mockApi = createServer((request, response) => {
    const path = request.url ?? '';
    const authorization = request.headers.authorization;
    apiRequests.push({ path, authorization });
    response.setHeader('content-type', 'application/json');

    if (path === '/api/v1/me' && request.method === 'GET') {
      if (authorization === `Bearer ${invalidUserKey}`) {
        response.writeHead(401);
        response.end(
          JSON.stringify({
            error: {
              code: 'INVALID_API_KEY',
              message: `Rejected token ${invalidUserKey}`,
              details: { privateFixture: 'must not be forwarded' },
            },
          }),
        );
        return;
      }

      if (authorization === `Bearer ${unavailableUserKey}`) {
        response.writeHead(503);
        response.end(
          JSON.stringify({
            error: {
              code: 'UPSTREAM_UNAVAILABLE',
              message: `Temporarily unavailable for ${unavailableUserKey}`,
              details: { privateFixture: 'must not be forwarded' },
            },
          }),
        );
        return;
      }

      const account = authorization === `Bearer ${userAlphaKey}` ? 'alpha' : 'beta';
      response.writeHead(200);
      response.end(JSON.stringify({ data: { account } }));
      return;
    }

    if (path === '/api/v1/summary' && request.method === 'GET') {
      const key = authorization?.replace('Bearer ', '') ?? '';
      response.writeHead(401);
      response.end(
        JSON.stringify({
          error: {
            code: 'INVALID_API_KEY',
            message: `Rejected token ${key}`,
            details: { privateFixture: 'must not be forwarded' },
          },
        }),
      );
      return;
    }

    if (path === '/api/v1/cards/base1-001' && request.method === 'GET') {
      response.writeHead(200);
      response.end(JSON.stringify({ data: { echoedAuthorization: authorization } }));
      return;
    }

    if (path === '/api/v1/wishlist/base1-001' && request.method === 'PUT') {
      if (authorization === `Bearer ${userAlphaKey}`) {
        response.writeHead(200);
        response.end(JSON.stringify({ data: { owner: 'alpha', present: true } }));
      } else {
        response.writeHead(403);
        response.end(JSON.stringify({ error: { code: 'INSUFFICIENT_PERMISSION', message: 'A write key is required.' } }));
      }
      return;
    }

    if (path === '/api/v1/openapi.json' && request.method === 'GET') {
      response.writeHead(200);
      response.end(JSON.stringify({ openapi: '3.1.0', 'x-fixture-secret': userAlphaKey }));
      return;
    }

    response.writeHead(404);
    response.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Mock route not found' } }));
  });

  const apiPort = await listen(mockApi);
  const port = await reservePort();
  const endpoint = `http://127.0.0.1:${port}/mcp`;
  const allowedOrigin = `http://127.0.0.1:${port}`;
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', 'src/index.ts', '--http'],
    {
      cwd: projectRoot,
      env: {
        ...process.env,
        LUNIDEX_API_KEY: '',
        LUNIDEX_API_BASE_URL: `http://127.0.0.1:${apiPort}/api/v1`,
        MCP_HTTP_HOST: '127.0.0.1',
        MCP_HTTP_PORT: String(port),
        MCP_ALLOWED_ORIGINS: allowedOrigin,
      },
      stdio: 'pipe',
    },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));

  const clients: Client[] = [];
  try {
    await waitForServer(endpoint, child);

    const missingCredential = await fetch(endpoint, { method: 'POST' });
    const malformedCredential = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: `Basic ${userAlphaKey}` },
    });
    assert.equal(missingCredential.status, 401);
    assert.equal(malformedCredential.status, 401);
    assert.equal(await missingCredential.text().then((text) => text.includes(userAlphaKey)), false);

    const crossOrigin = await fetch(endpoint, {
      method: 'POST',
      headers: { Origin: 'https://attacker.example', Authorization: `Bearer ${userAlphaKey}` },
    });
    const malformedOrigin = await fetch(endpoint, {
      method: 'POST',
      headers: { Origin: 'null', Authorization: `Bearer ${userAlphaKey}` },
    });
    assert.equal(crossOrigin.status, 403);
    assert.equal(malformedOrigin.status, 403);
    assert.equal(apiRequests.length, 0);

    const meRequestsBeforeOversize = apiRequests.length;
    const oversizedBody = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${userAlphaKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'oversized',
        method: 'tools/call',
        params: { name: 'get_me', arguments: { payload: 'x'.repeat(2 * 1024 * 1024) } },
      }),
    });
    assert.equal(oversizedBody.status, 413);
    assert.equal(oversizedBody.headers.get('connection'), 'close');
    assert.equal(apiRequests.length, meRequestsBeforeOversize + 1);
    assert.deepEqual(apiRequests.at(-1), {
      path: '/api/v1/me',
      authorization: `Bearer ${userAlphaKey}`,
    });

    const invalidDiscovery = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${invalidUserKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    const invalidDiscoveryText = await invalidDiscovery.text();
    assert.equal(invalidDiscovery.status, 401);
    assert.equal(invalidDiscoveryText.includes(invalidUserKey), false);
    assert.equal(invalidDiscoveryText.includes('privateFixture'), false);
    assert.equal(countMeRequests(invalidUserKey), 1);

    const unavailableDiscovery = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${unavailableUserKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    });
    const unavailableDiscoveryText = await unavailableDiscovery.text();
    assert.equal(unavailableDiscovery.status, 503);
    assert.equal(unavailableDiscoveryText.includes(unavailableUserKey), false);
    assert.equal(unavailableDiscoveryText.includes('privateFixture'), false);
    assert.equal(countMeRequests(unavailableUserKey), 1);

    const makeClient = async (
      name: string,
      apiKey: string,
      mode: 'auto' | 'legacy',
      includeOrigin: boolean,
    ): Promise<Client> => {
      const client = new Client({ name, version: '0.1.0' }, { versionNegotiation: { mode } });
      const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
        requestInit: {
          headers: {
            Authorization: `Bearer ${apiKey}`,
            ...(includeOrigin ? { Origin: allowedOrigin } : {}),
          },
        },
      });
      await client.connect(transport);
      clients.push(client);
      return client;
    };

    const alpha = await makeClient('composio-lunidex-alpha', userAlphaKey, 'auto', false);
    const beta = await makeClient('composio-lunidex-beta', userBetaKey, 'legacy', true);
    const alphaMeRequestsBeforeList = countMeRequests(userAlphaKey);
    // The legacy SDK starts its initial SSE GET asynchronously after the
    // notifications/initialized POST returns 202. Let that handshake exchange
    // finish before measuring the single tools/list exchange below.
    await waitForMeRequests(userBetaKey, 3);
    const betaMeRequestsBeforeList = countMeRequests(userBetaKey);
    assert.equal(betaMeRequestsBeforeList, 3);
    const [{ tools: alphaTools }, { tools: betaTools }] = await Promise.all([
      alpha.listTools(),
      beta.listTools(),
    ]);
    assert.equal(alphaTools.length, 38);
    assert.equal(betaTools.length, 38);
    assert.equal(countMeRequests(userAlphaKey), alphaMeRequestsBeforeList + 1);
    assert.equal(countMeRequests(userBetaKey), betaMeRequestsBeforeList + 1);

    const alphaMeRequestsBeforeToolCall = countMeRequests(userAlphaKey);
    const betaMeRequestsBeforeToolCall = countMeRequests(userBetaKey);
    const [alphaProfile, betaProfile] = await Promise.all([
      alpha.callTool({ name: 'get_me', arguments: {} }),
      beta.callTool({ name: 'get_me', arguments: {} }),
    ]);
    assert.equal(countMeRequests(userAlphaKey), alphaMeRequestsBeforeToolCall + 2);
    assert.equal(countMeRequests(userBetaKey), betaMeRequestsBeforeToolCall + 2);
    assert.equal(JSON.parse(textContent(alphaProfile)).data.account, 'alpha');
    assert.equal(JSON.parse(textContent(betaProfile)).data.account, 'beta');

    const alphaMeRequestsBeforeInvalidSchema = countMeRequests(userAlphaKey);
    const invalid = await alpha.callTool({ name: 'list_cards', arguments: { limit: 101 } });
    assert.equal(invalid.isError, true);
    assert.equal(apiRequests.filter((request) => request.path === '/api/v1/cards?limit=101').length, 0);
    assert.equal(countMeRequests(userAlphaKey), alphaMeRequestsBeforeInvalidSchema + 1);

    const requestsBeforeComplexityCheck = apiRequests.length;
    let complexityError: string | undefined;
    try {
      const tooComplex = await alpha.callTool({
        name: 'get_me',
        arguments: { payload: Array.from({ length: 305_000 }, () => 0) },
      });
      assert.equal(tooComplex.isError, true);
      complexityError = textContent(tooComplex);
    } catch (error) {
      complexityError = String(error);
    }
    assert.match(complexityError ?? '', /maximum of 305000 elements/i);
    assert.equal(apiRequests.length, requestsBeforeComplexityCheck + 1);
    assert.equal(apiRequests.at(-1)?.path, '/api/v1/me');

    const rejected = await beta.callTool({ name: 'get_summary', arguments: {} });
    const rejectedText = textContent(rejected);
    assert.equal(rejected.isError, true);
    assert.match(rejectedText, /Rejected token \[redacted\]/);
    assert.equal(rejectedText.includes(userBetaKey), false);
    assert.equal(rejectedText.includes('privateFixture'), false);

    const echoed = await alpha.callTool({
      name: 'get_card',
      arguments: { cardId: 'base1-001' },
    });
    const echoedText = textContent(echoed);
    assert.equal(echoed.isError ?? false, false);
    assert.match(echoedText, /Bearer \[redacted\]/);
    assert.equal(echoedText.includes(userAlphaKey), false);

    const wishlistWrite = { name: 'set_wishlist_card', arguments: { cardId: 'base1-001', present: true } };
    const [acceptedWrite, rejectedWrite] = await Promise.all([
      alpha.callTool(wishlistWrite),
      beta.callTool(wishlistWrite),
    ]);
    assert.equal(acceptedWrite.isError ?? false, false);
    assert.equal(JSON.parse(textContent(acceptedWrite)).data.owner, 'alpha');
    assert.equal(rejectedWrite.isError, true);
    assert.match(textContent(rejectedWrite), /INSUFFICIENT_PERMISSION/);
    assert.deepEqual(
      apiRequests.filter((request) => request.path === '/api/v1/wishlist/base1-001')
        .map((request) => request.authorization).sort(),
      [`Bearer ${userAlphaKey}`, `Bearer ${userBetaKey}`].sort(),
    );

    const openApi = await alpha.readResource({ uri: 'lunidex://api/openapi' });
    const openApiText = openApi.contents[0];
    assert.ok(openApiText && 'text' in openApiText);
    assert.equal(openApiText.text.includes(userAlphaKey), false);
    assert.equal(
      apiRequests.find((request) => request.path === '/api/v1/openapi.json')?.authorization,
      undefined,
    );

    assert.ok(
      apiRequests.some(
        (request) => request.path === '/api/v1/me' && request.authorization === `Bearer ${userAlphaKey}`,
      ),
    );
    assert.ok(
      apiRequests.some(
        (request) => request.path === '/api/v1/me' && request.authorization === `Bearer ${userBetaKey}`,
      ),
    );
    assert.equal(apiRequests.some((request) => request.authorization === 'Bearer '), false);

    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(stdout.includes(userAlphaKey), false);
    assert.equal(stdout.includes(userBetaKey), false);
    assert.equal(stderr.includes(userAlphaKey), false);
    assert.equal(stderr.includes(userBetaKey), false);
    assert.equal(stdout.includes(invalidUserKey), false);
    assert.equal(stdout.includes(unavailableUserKey), false);
    assert.equal(stderr.includes(invalidUserKey), false);
    assert.equal(stderr.includes(unavailableUserKey), false);
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
    child.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null) {
        resolve();
      } else {
        child.once('exit', () => resolve());
        setTimeout(() => resolve(), 1_000).unref();
      }
    });
    await new Promise<void>((resolve, reject) => {
      mockApi.close((error) => (error ? reject(error) : resolve()));
    });
  }
});
