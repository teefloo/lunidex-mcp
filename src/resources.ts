import type { McpServer } from '@modelcontextprotocol/server';
import { LunidexApiClient } from './api.js';

export function registerLunidexResources(
  server: McpServer,
  api = new LunidexApiClient(),
): void {
  server.registerResource(
    'api-openapi',
    'lunidex://api/openapi',
    {
      description: 'The public OpenAPI 3.1 specification for the Lunidex API.',
      mimeType: 'application/json',
    },
    async (uri) => {
      const document = await api.fetchOpenApiDocument();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: api.redact(JSON.stringify(document)),
          },
        ],
      };
    },
  );
}
