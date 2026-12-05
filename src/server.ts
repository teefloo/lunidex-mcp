import { McpServer } from '@modelcontextprotocol/server';
import { LunidexApiClient } from './api.js';
import { registerLunidexResources } from './resources.js';
import { registerLunidexTools } from './tools.js';

export function createLunidexServer(
  api = new LunidexApiClient(),
  options: { maxToolInputElements?: number } = {},
): McpServer {
  const server = new McpServer({ name: 'lunidex', version: '0.1.0' }, options);
  registerLunidexTools(server, api);
  registerLunidexResources(server, api);
  return server;
}
