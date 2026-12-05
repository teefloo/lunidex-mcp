import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createHttpServer } from './http.js';
import { createLunidexServer } from './server.js';

export { createLunidexServer };

if (process.argv.includes('--http') || process.env.MCP_TRANSPORT === 'http') {
  const server = createHttpServer();
  server.on('error', () => {
    process.exitCode = 1;
  });
} else {
  void serveStdio(() => createLunidexServer());
}
