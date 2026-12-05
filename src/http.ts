import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { LunidexApiClient, LunidexApiError } from './api.js';
import { createLunidexServer } from './server.js';

const DEFAULT_ALLOWED_ORIGINS = ['https://mcp.lunidex.app'];
const DEFAULT_HTTP_HOST = '127.0.0.1';
const DEFAULT_HTTP_PORT = 3001;
const MAX_BEARER_TOKEN_LENGTH = 4096;
const MAX_HTTP_REQUEST_BODY_SIZE = 2 * 1024 * 1024;
const MAX_TOOL_INPUT_ELEMENTS = 305_000;

export function readBearerToken(authorization: string | null): string | null {
  if (!authorization) return null;
  const match = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/i.exec(authorization);
  if (!match || match[1].length > MAX_BEARER_TOKEN_LENGTH) return null;
  return match[1];
}

function parseOrigin(value: string): string | null {
  try {
    const origin = new URL(value);
    if (
      (origin.protocol !== 'https:' && origin.protocol !== 'http:') ||
      origin.origin === 'null' ||
      origin.username !== '' ||
      origin.password !== '' ||
      origin.pathname !== '/' ||
      origin.search !== '' ||
      origin.hash !== '' ||
      value !== origin.origin
    ) {
      return null;
    }
    return origin.origin;
  } catch {
    return null;
  }
}

export function isAllowedOrigin(originHeader: string | null, env: NodeJS.ProcessEnv = process.env): boolean {
  if (originHeader === null) return true;
  const origin = parseOrigin(originHeader);
  if (!origin) return false;

  const allowedOrigins = new Set(DEFAULT_ALLOWED_ORIGINS);
  for (const configuredOrigin of (env.MCP_ALLOWED_ORIGINS ?? '').split(',')) {
    const configured = configuredOrigin.trim();
    if (!configured) continue;
    const parsed = parseOrigin(configured);
    if (parsed) allowedOrigins.add(parsed);
  }
  return allowedOrigins.has(origin);
}

export async function closeAfterResponseBody(
  response: Response,
  close: () => Promise<void>,
): Promise<Response> {
  if (!response.body) {
    await close().catch(() => undefined);
    return response;
  }

  const reader = response.body.getReader();
  let closePromise: Promise<void> | undefined;
  const closeOnce = (): Promise<void> => {
    closePromise ??= close().catch(() => undefined);
    return closePromise;
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          await closeOnce();
          reader.releaseLock();
          return;
        }
        controller.enqueue(value);
      } catch (error) {
        controller.error(error);
        await closeOnce();
        reader.releaseLock();
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } finally {
        await closeOnce();
        reader.releaseLock();
      }
    },
  });

  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function unauthorizedResponse(): Response {
  return Response.json(
    { error: 'unauthorized', message: 'A valid Lunidex Bearer API key is required.' },
    { status: 401, headers: { 'www-authenticate': 'Bearer realm="lunidex-mcp"' } },
  );
}

function forbiddenOriginResponse(): Response {
  return Response.json({ error: 'forbidden', message: 'Origin is not allowed.' }, { status: 403 });
}

function forbiddenCredentialResponse(): Response {
  return Response.json(
    { error: 'forbidden', message: 'The Lunidex API key is not authorized for this endpoint.' },
    { status: 403 },
  );
}

function authenticationUnavailableResponse(): Response {
  return Response.json(
    { error: 'authentication_unavailable', message: 'Lunidex authentication could not be verified.' },
    { status: 503 },
  );
}

export async function handleHttpRequest(request: Request): Promise<Response> {
  if (!isAllowedOrigin(request.headers.get('origin'))) return forbiddenOriginResponse();

  const apiKey = readBearerToken(request.headers.get('authorization'));
  if (!apiKey) return unauthorizedResponse();

  if (new URL(request.url).pathname !== '/mcp') {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }

  const requestEnv: NodeJS.ProcessEnv = {
    ...process.env,
    LUNIDEX_API_KEY: apiKey,
  };
  const api = new LunidexApiClient(requestEnv);
  try {
    await api.get('me');
  } catch (error) {
    if (error instanceof LunidexApiError && error.status === 401) {
      return unauthorizedResponse();
    }
    if (error instanceof LunidexApiError && error.status === 403) {
      return forbiddenCredentialResponse();
    }
    return authenticationUnavailableResponse();
  }

  const handler = createMcpHandler(
    (context) => {
      const contextKey = readBearerToken(context.requestInfo?.headers.get('authorization') ?? null);
      if (!contextKey || contextKey !== apiKey) {
        throw new Error('HTTP request authentication is unavailable.');
      }
      return createLunidexServer(api, {
        maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS,
      });
    },
    {
      legacy: 'stateless',
      maxRequestBodySize: MAX_HTTP_REQUEST_BODY_SIZE,
      onerror: () => undefined,
    },
  );

  try {
    const response = await handler.fetch(request);
    return await closeAfterResponseBody(response, () => handler.close());
  } catch (error) {
    await handler.close().catch(() => undefined);
    throw error;
  }
}

function toWebRequest(request: IncomingMessage): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  }

  const method = request.method ?? 'GET';
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const body = hasBody
    ? (Readable.toWeb(request) as ReadableStream<Uint8Array>)
    : undefined;

  return new Request(new URL(request.url ?? '/', 'http://localhost'), {
    method,
    headers,
    ...(body ? { body, duplex: 'half' as const } : {}),
  });
}

async function writeWebResponse(response: Response, outgoing: ServerResponse): Promise<void> {
  outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()));
  if (!response.body) {
    outgoing.end();
    return;
  }
  const body = response.body as unknown as Parameters<typeof Readable.fromWeb>[0];
  await pipeline(Readable.fromWeb(body), outgoing);
}

async function handleNodeRequest(
  incoming: IncomingMessage,
  outgoing: ServerResponse,
): Promise<void> {
  try {
    const request = toWebRequest(incoming);
    const response = await handleHttpRequest(request);
    if (response.status === 413) {
      // The SDK may reject on Content-Length before consuming the HTTP body.
      outgoing.shouldKeepAlive = false;
    }
    await writeWebResponse(response, outgoing);
  } catch {
    if (!outgoing.headersSent) {
      outgoing.writeHead(500, { 'content-type': 'application/json' });
      outgoing.end(JSON.stringify({ error: 'internal_error' }));
    } else {
      outgoing.destroy();
    }
  }
}

function readPort(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return DEFAULT_HTTP_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('MCP_HTTP_PORT must be an integer from 1 to 65535.');
  }
  return port;
}

export function createHttpServer(): Server {
  const host = process.env.MCP_HTTP_HOST?.trim() || DEFAULT_HTTP_HOST;
  const port = readPort(process.env.MCP_HTTP_PORT);
  const server = createServer((incoming, outgoing) => {
    void handleNodeRequest(incoming, outgoing);
  });
  server.listen(port, host);
  return server;
}
