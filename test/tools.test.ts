import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { LunidexApiClient } from '../src/api.js';
import { registerLunidexTools } from '../src/tools.js';

async function connectInMemory(api: LunidexApiClient) {
  const server = new McpServer({ name: 'lunidex-test', version: '0.1.0' });
  registerLunidexTools(server, api);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'lunidex-test-client', version: '0.1.0' });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return {
    server,
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

function textContent(result: { content: Array<{ type: string; text?: string }> }): string {
  const item = result.content.find((content) => content.type === 'text');
  assert.ok(item?.text);
  return item.text;
}

test('registers all 38 read and write tools including binder tools', async () => {
  const api = new LunidexApiClient({});
  const session = await connectInMemory(api);
  try {
    const { tools } = await session.client.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name),
      [
        'get_me',
        'get_summary',
        'list_cards',
        'get_card',
        'search_sealed_catalogue',
        'list_sealed_positions',
        'get_sealed_position',
        'list_sealed_transactions',
        'get_sealed_transaction',
        'set_card_quantity',
        'create_sealed_transaction',
        'update_sealed_transaction',
        'void_sealed_transaction',
        'list_binders',
        'get_binder',
        'create_binder',
        'rename_binder',
        'add_cards_to_binder',
        'set_binder_card_quantity',
        'move_binder_cards',
        'remove_cards_from_binder',
        'get_binder_layout',
        'move_binder_card',
        'set_binder_layout',
        'search_card_catalogue',
        'get_card_note',
        'set_card_note',
        'list_wishlist',
        'set_wishlist_card',
        'list_decks',
        'get_deck',
        'create_deck',
        'rename_deck',
        'delete_deck',
        'set_deck_card_quantity',
        'delete_binder',
        'get_sealed_alias',
        'set_sealed_alias',
      ],
    );
  } finally {
    await session.close();
  }
});

test('maps every read-only MCP tool to its verified Lunidex API route and query', async () => {
  const requests: Array<{ pathname: string; query: Record<string, string> }> = [];
  const api = new LunidexApiClient(
    {
      LUNIDEX_API_KEY: 'local-test-key',
      LUNIDEX_API_BASE_URL: 'http://127.0.0.1:43119/api/v1',
    },
    async (input) => {
      const url = new URL(String(input));
      requests.push({
        pathname: url.pathname,
        query: Object.fromEntries(url.searchParams.entries()),
      });
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    },
  );
  const session = await connectInMemory(api);
  try {
    const calls = [
      { name: 'get_me', arguments: {} },
      { name: 'get_summary', arguments: {} },
      {
        name: 'list_cards',
        arguments: { cursor: 'cards-next', limit: 12, language: 'fr', set: 'base1' },
      },
      { name: 'get_card', arguments: { cardId: 'base1-001', language: 'en' } },
      { name: 'search_sealed_catalogue', arguments: { q: 'elite trainer', cursor: 'catalogue-next' } },
      {
        name: 'list_sealed_positions',
        arguments: { cursor: 'positions-next', limit: 8, language: 'ja', productId: 12345 },
      },
      { name: 'get_sealed_position', arguments: { productId: 12345, includeLots: true } },
      {
        name: 'list_sealed_transactions',
        arguments: {
          cursor: 'transactions-next',
          limit: 5,
          language: 'en',
          productId: 12345,
          type: 'buy',
          includeVoided: true,
          voided: false,
        },
      },
      {
        name: 'get_sealed_transaction',
        arguments: { id: '00000000-0000-4000-8000-000000000002' },
      },
    ];

    for (const call of calls) {
      const result = await session.client.callTool(call);
      assert.equal(result.isError ?? false, false, `${call.name} should succeed`);
    }

    assert.deepEqual(requests, [
      { pathname: '/api/v1/me', query: {} },
      { pathname: '/api/v1/summary', query: {} },
      {
        pathname: '/api/v1/cards',
        query: { cursor: 'cards-next', limit: '12', language: 'fr', set: 'base1' },
      },
      { pathname: '/api/v1/cards/base1-001', query: { language: 'en' } },
      {
        pathname: '/api/v1/sealed/catalogue',
        query: { q: 'elite trainer', cursor: 'catalogue-next' },
      },
      {
        pathname: '/api/v1/sealed/positions',
        query: { cursor: 'positions-next', limit: '8', language: 'ja', productId: '12345' },
      },
      { pathname: '/api/v1/sealed/positions/12345', query: { includeLots: 'true' } },
      {
        pathname: '/api/v1/sealed/transactions',
        query: {
          cursor: 'transactions-next',
          limit: '5',
          language: 'en',
          productId: '12345',
          type: 'buy',
          includeVoided: 'true',
          voided: 'false',
        },
      },
      {
        pathname: '/api/v1/sealed/transactions/00000000-0000-4000-8000-000000000002',
        query: {},
      },
    ]);
  } finally {
    await session.close();
  }
});

test('maps write tools to the verified Lunidex routes and optimistic revision fields', async () => {
  const requests: Array<{
    method: string;
    pathname: string;
    body: unknown;
    authorization: string | null;
    idempotencyKey: string | null;
  }> = [];
  const apiKey = 'write-test-key';
  const api = new LunidexApiClient(
    {
      LUNIDEX_API_KEY: apiKey,
      LUNIDEX_API_BASE_URL: 'http://127.0.0.1:43121/api/v1',
    },
    async (input, init) => {
      const headers = new Headers(init?.headers);
      requests.push({
        method: init?.method ?? '',
        pathname: new URL(String(input)).pathname,
        body: JSON.parse(String(init?.body)),
        authorization: headers.get('authorization'),
        idempotencyKey: headers.get('idempotency-key'),
      });
      return new Response(JSON.stringify({ data: { saved: true } }), { status: 200 });
    },
  );
  const session = await connectInMemory(api);
  const id = '00000000-0000-4000-8000-000000000002';
  const transactionDraft = {
    kind: 'buy',
    cardmarketProductId: 12345,
    language: 'en',
    date: '2026-09-28',
    quantity: 1,
    unitPriceCents: 2500,
    platform: 'Les Trésors d’Idunn',
    counterparty: 'Boutique locale',
    storage: 'Armoire 1',
    notes: 'Scellé, facture conservée.',
  };
  try {
    const writes = [
      {
        name: 'set_card_quantity',
        arguments: { cardId: 'base1-001', language: 'en', variant: 'normal', quantity: 2 },
      },
      {
        name: 'create_sealed_transaction',
        arguments: {
          idempotencyKey: 'mcp-create-20260928-0001',
          expectedRevision: 3,
          ...transactionDraft,
        },
      },
      {
        name: 'update_sealed_transaction',
        arguments: { id, revision: 1, expectedRevision: 4, ...transactionDraft },
      },
      {
        name: 'void_sealed_transaction',
        arguments: { id, revision: 1, expectedRevision: 5 },
      },
    ];

    for (const write of writes) {
      const result = await session.client.callTool(write);
      assert.equal(result.isError ?? false, false, `${write.name} should succeed`);
    }

    assert.deepEqual(requests, [
      {
        method: 'PUT',
        pathname: '/api/v1/cards/base1-001',
        body: { language: 'en', variant: 'normal', quantity: 2 },
        authorization: `Bearer ${apiKey}`,
        idempotencyKey: null,
      },
      {
        method: 'POST',
        pathname: '/api/v1/sealed/transactions',
        body: { expectedRevision: 3, ...transactionDraft },
        authorization: `Bearer ${apiKey}`,
        idempotencyKey: 'mcp-create-20260928-0001',
      },
      {
        method: 'PATCH',
        pathname: `/api/v1/sealed/transactions/${id}`,
        body: { revision: 1, expectedRevision: 4, ...transactionDraft },
        authorization: `Bearer ${apiKey}`,
        idempotencyKey: null,
      },
      {
        method: 'POST',
        pathname: `/api/v1/sealed/transactions/${id}/void`,
        body: { revision: 1, expectedRevision: 5 },
        authorization: `Bearer ${apiKey}`,
        idempotencyKey: null,
      },
    ]);

    const invalidCardQuantity = await session.client.callTool({
      name: 'set_card_quantity',
      arguments: { cardId: 'base1-001', language: 'en', variant: 'normal', quantity: 10_001 },
    });
    const invalidIdempotencyKey = await session.client.callTool({
      name: 'create_sealed_transaction',
      arguments: {
        idempotencyKey: 'short',
        expectedRevision: 3,
        ...transactionDraft,
      },
    });
    const metadataTooLong = await session.client.callTool({
      name: 'create_sealed_transaction',
      arguments: {
        idempotencyKey: 'mcp-create-oversized-metadata',
        expectedRevision: 3,
        ...transactionDraft,
        storage: 'x'.repeat(513),
      },
    });
    assert.equal(metadataTooLong.isError, true);
    const missingUpdateRevision = await session.client.callTool({
      name: 'update_sealed_transaction',
      arguments: { id, revision: 0, expectedRevision: 4, ...transactionDraft },
    });
    const missingVoidRevision = await session.client.callTool({
      name: 'void_sealed_transaction',
      arguments: { id, revision: 1 },
    });

    assert.equal(invalidCardQuantity.isError, true);
    assert.equal(invalidIdempotencyKey.isError, true);
    assert.equal(missingUpdateRevision.isError, true);
    assert.equal(missingVoidRevision.isError, true);
    assert.equal(requests.length, 4);
  } finally {
    await session.close();
  }
});

test('accepts and forwards a multi-product exchange with manual lot selections', async () => {
  let requestBody: unknown;
  const api = new LunidexApiClient(
    {
      LUNIDEX_API_KEY: 'multi-exchange-test-key',
      LUNIDEX_API_BASE_URL: 'http://127.0.0.1:43122/api/v1',
    },
    async (_input, init) => {
      requestBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ data: { saved: true } }), { status: 201 });
    },
  );
  const session = await connectInMemory(api);
  const exchangeGives = [
    {
      cardmarketProductId: 895551,
      language: 'fr',
      quantity: 1,
      selections: [{ lotId: 'fixture-etb-lot', quantity: 1 }],
    },
    {
      cardmarketProductId: 895560,
      language: 'fr',
      quantity: 2,
      selections: [{ lotId: 'fixture-binder-lot', quantity: 2 }],
    },
  ];
  try {
    const result = await session.client.callTool({
      name: 'create_sealed_transaction',
      arguments: {
        idempotencyKey: 'fixture-multi-exchange-01',
        expectedRevision: 7,
        kind: 'exchange',
        cardmarketProductId: 818574,
        language: 'fr',
        date: '2026-12-04',
        quantity: 1,
        exchangeGives,
        allocationMethod: 'manual',
      },
    });

    assert.equal(result.isError ?? false, false);
    assert.deepEqual(requestBody, {
      expectedRevision: 7,
      kind: 'exchange',
      cardmarketProductId: 818574,
      language: 'fr',
      date: '2026-12-04',
      quantity: 1,
      exchangeGives,
      allocationMethod: 'manual',
    });
  } finally {
    await session.close();
  }
});

test('preserves legacy single-product exchanges and rejects ambiguous selection payloads', async () => {
  const requests: unknown[] = [];
  const api = new LunidexApiClient(
    {
      LUNIDEX_API_KEY: 'legacy-exchange-test-key',
      LUNIDEX_API_BASE_URL: 'http://127.0.0.1:43122/api/v1',
    },
    async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ data: { saved: true } }), { status: 201 });
    },
  );
  const session = await connectInMemory(api);
  try {
    const legacy = await session.client.callTool({
      name: 'create_sealed_transaction',
      arguments: {
        idempotencyKey: 'fixture-legacy-exchange-01',
        expectedRevision: 7,
        kind: 'exchange',
        cardmarketProductId: 300,
        language: 'fr',
        date: '2026-12-04',
        quantity: 1,
        exchangeGive: { cardmarketProductId: 100, language: 'fr', quantity: 1 },
        selections: [{ lotId: 'fixture-legacy-lot', quantity: 1 }],
        allocationMethod: 'manual',
      },
    });
    assert.equal(legacy.isError ?? false, false);

    const ambiguous = await session.client.callTool({
      name: 'create_sealed_transaction',
      arguments: {
        idempotencyKey: 'fixture-ambiguous-exchange-01',
        expectedRevision: 7,
        kind: 'exchange',
        cardmarketProductId: 300,
        language: 'fr',
        date: '2026-12-04',
        quantity: 1,
        exchangeGives: [{ cardmarketProductId: 100, language: 'fr', quantity: 1, selections: [] }],
        selections: [{ lotId: 'fixture-legacy-lot', quantity: 1 }],
        allocationMethod: 'manual',
      },
    });

    assert.equal(ambiguous.isError, true);
    assert.deepEqual(requests, [{
      expectedRevision: 7,
      kind: 'exchange',
      cardmarketProductId: 300,
      language: 'fr',
      date: '2026-12-04',
      quantity: 1,
      exchangeGive: { cardmarketProductId: 100, language: 'fr', quantity: 1 },
      selections: [{ lotId: 'fixture-legacy-lot', quantity: 1 }],
      allocationMethod: 'manual',
    }]);
  } finally {
    await session.close();
  }
});

test('surfaces Lunidex write-permission errors without retrying the mutation', async () => {
  let requests = 0;
  const api = new LunidexApiClient(
    { LUNIDEX_API_KEY: 'read-only-test-key' },
    async () => {
      requests += 1;
      return new Response(
        JSON.stringify({ error: { code: 'INSUFFICIENT_PERMISSION', message: 'This API key does not allow writes.' } }),
        { status: 403 },
      );
    },
  );
  const session = await connectInMemory(api);
  try {
    const result = await session.client.callTool({
      name: 'set_card_quantity',
      arguments: { cardId: 'base1-001', language: 'en', variant: 'normal', quantity: 2 },
    });

    assert.equal(result.isError, true);
    assert.match(textContent(result), /INSUFFICIENT_PERMISSION/);
    assert.equal(requests, 1);
  } finally {
    await session.close();
  }
});

test('validates pagination, filters, UUIDs and exact tool arguments before making API calls', async () => {
  let requests = 0;
  const api = new LunidexApiClient({}, async () => {
    requests += 1;
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  });
  const session = await connectInMemory(api);
  try {
    const invalidLimit = await session.client.callTool({
      name: 'list_cards',
      arguments: { limit: 101 },
    });
    const invalidProductId = await session.client.callTool({
      name: 'get_sealed_position',
      arguments: { productId: 0 },
    });
    const invalidTransactionId = await session.client.callTool({
      name: 'get_sealed_transaction',
      arguments: { id: 'not-a-uuid' },
    });
    const unknownArgument = await session.client.callTool({
      name: 'get_me',
      arguments: { unexpected: true },
    });

    assert.equal(invalidLimit.isError, true);
    assert.equal(invalidProductId.isError, true);
    assert.equal(invalidTransactionId.isError, true);
    assert.equal(unknownArgument.isError, true);
    assert.equal(requests, 0);
  } finally {
    await session.close();
  }
});

test('accepts 150 Unicode code points and opaque cursors without an invented length limit', async () => {
  const mockBearer = randomBytes(32).toString('base64url');
  let requestUrl: URL | undefined;
  let requests = 0;
  const api = new LunidexApiClient(
    { LUNIDEX_API_KEY: mockBearer, LUNIDEX_API_BASE_URL: 'http://127.0.0.1:43118/api/v1' },
    async (input) => {
      requests += 1;
      requestUrl = new URL(String(input));
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    },
  );
  const session = await connectInMemory(api);
  try {
    const query = '😀'.repeat(150);
    const longCursor = 'opaque-cursor'.repeat(300);
    const accepted = await session.client.callTool({
      name: 'search_sealed_catalogue',
      arguments: { q: query, cursor: longCursor },
    });
    const rejected = await session.client.callTool({
      name: 'search_sealed_catalogue',
      arguments: { q: `${query}😀` },
    });

    assert.equal(accepted.isError ?? false, false);
    assert.equal(requestUrl?.searchParams.get('q'), query);
    assert.equal(requestUrl?.searchParams.get('cursor'), longCursor);
    assert.equal(rejected.isError, true);
    assert.equal(requests, 1);
  } finally {
    await session.close();
  }
});

test('returns a clear MCP configuration error when the key is absent', async () => {
  let requests = 0;
  const api = new LunidexApiClient({}, async () => {
    requests += 1;
    return new Response(JSON.stringify({ data: null }), { status: 200 });
  });
  const session = await connectInMemory(api);
  try {
    const result = await session.client.callTool({ name: 'get_me', arguments: {} });
    const responseText = textContent(result);
    assert.equal(result.isError, true);
    assert.match(responseText, /MISSING_API_KEY/);
    assert.match(responseText, /LUNIDEX_API_KEY/);
    assert.equal(requests, 0);
  } finally {
    await session.close();
  }
});

test('maps binder read and write tools to their verified Lunidex API routes, queries, and bodies', async () => {
  const requests: Array<{
    method: string;
    pathname: string;
    query: Record<string, string>;
    body: unknown;
    authorization: string | null;
  }> = [];
  const apiKey = 'binder-test-key';
  const api = new LunidexApiClient(
    {
      LUNIDEX_API_KEY: apiKey,
      LUNIDEX_API_BASE_URL: 'http://127.0.0.1:43123/api/v1',
    },
    async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      requests.push({
        method: init?.method ?? 'GET',
        pathname: url.pathname,
        query: Object.fromEntries(url.searchParams.entries()),
        body: init?.body ? JSON.parse(String(init.body)) : null,
        authorization: headers.get('authorization'),
      });
      return new Response(JSON.stringify({ data: { ok: true } }), { status: 200 });
    },
  );
  const session = await connectInMemory(api);
  const binderId = '11111111-1111-4111-8111-111111111111';
  const targetBinderId = '22222222-2222-4222-8222-222222222222';
  try {
    const calls = [
      {
        name: 'list_binders',
        arguments: { q: 'Trade', cursor: 'binders-next', limit: 20 },
      },
      {
        name: 'get_binder',
        arguments: { binderId, cursor: 'cards-next', limit: 50, language: 'fr', q: 'Pikachu' },
      },
      {
        name: 'create_binder',
        arguments: { name: '  Trade Binder  ', description: 'Duplicates for trade' },
      },
      {
        name: 'rename_binder',
        arguments: { binderId, name: 'Main Trade Binder', description: 'Updated desc' },
      },
      {
        name: 'add_cards_to_binder',
        arguments: {
          binderId,
          cards: [
            { cardId: 'base1-4', language: 'fr', variant: 'holo', quantity: 2 },
            { cardId: 'base1-25', language: 'en' },
          ],
          onDuplicate: 'increment',
          syncCollection: true,
        },
      },
      {
        name: 'set_binder_card_quantity',
        arguments: {
          binderId,
          cardId: 'base1-4',
          language: 'fr',
          quantity: 3,
          variant: 'holo',
          syncCollection: false,
        },
      },
      {
        name: 'move_binder_cards',
        arguments: {
          sourceBinderId: binderId,
          targetBinderId,
          cards: [{ cardId: 'base1-4', language: 'fr', quantity: 1 }],
        },
      },
      {
        name: 'remove_cards_from_binder',
        arguments: {
          binderId,
          cards: [{ cardId: 'base1-25', language: 'en' }],
        },
      },
      {
        name: 'get_binder_layout',
        arguments: {
          binderId,
          page: 2,
          includeMetadata: true,
        },
      },
      {
        name: 'move_binder_card',
        arguments: {
          binderId,
          cardId: 'base1-4',
          language: 'fr',
          copyIndex: 0,
          targetPage: 1,
          targetSlot: 9,
          mode: 'swap',
          expectedSnapshot: 'snap-123',
        },
      },
      {
        name: 'set_binder_layout',
        arguments: {
          binderId,
          gridPreset: '3x3',
          cardOrder: [
            { cardId: 'base1-4', language: 'fr', copyIndex: 0, copyCount: 1 },
            { cardId: 'base1-25', language: 'en', copyCount: 2 },
          ],
          expectedSnapshot: 'snap-124',
        },
      },
    ];

    for (const call of calls) {
      const result = await session.client.callTool(call);
      assert.equal(result.isError ?? false, false, `${call.name} should succeed`);
    }

    assert.deepEqual(requests, [
      {
        method: 'GET',
        pathname: '/api/v1/binders',
        query: { q: 'Trade', cursor: 'binders-next', limit: '20' },
        body: null,
        authorization: `Bearer ${apiKey}`,
      },
      {
        method: 'GET',
        pathname: `/api/v1/binders/${binderId}`,
        query: { cursor: 'cards-next', limit: '50', language: 'fr', q: 'Pikachu' },
        body: null,
        authorization: `Bearer ${apiKey}`,
      },
      {
        method: 'POST',
        pathname: '/api/v1/binders',
        query: {},
        body: { name: 'Trade Binder', description: 'Duplicates for trade' },
        authorization: `Bearer ${apiKey}`,
      },
      {
        method: 'PATCH',
        pathname: `/api/v1/binders/${binderId}`,
        query: {},
        body: { name: 'Main Trade Binder', description: 'Updated desc' },
        authorization: `Bearer ${apiKey}`,
      },
      {
        method: 'POST',
        pathname: `/api/v1/binders/${binderId}/cards`,
        query: {},
        body: {
          cards: [
            { cardId: 'base1-4', language: 'fr', variant: 'holo', quantity: 2 },
            { cardId: 'base1-25', language: 'en' },
          ],
          onDuplicate: 'increment',
          syncCollection: true,
        },
        authorization: `Bearer ${apiKey}`,
      },
      {
        method: 'PUT',
        pathname: `/api/v1/binders/${binderId}/cards/base1-4`,
        query: {},
        body: {
          language: 'fr',
          quantity: 3,
          variant: 'holo',
          syncCollection: false,
        },
        authorization: `Bearer ${apiKey}`,
      },
      {
        method: 'POST',
        pathname: `/api/v1/binders/${binderId}/cards/move`,
        query: {},
        body: {
          targetBinderId,
          cards: [{ cardId: 'base1-4', language: 'fr', quantity: 1 }],
        },
        authorization: `Bearer ${apiKey}`,
      },
      {
        method: 'POST',
        pathname: `/api/v1/binders/${binderId}/cards/remove`,
        query: {},
        body: {
          cards: [{ cardId: 'base1-25', language: 'en' }],
        },
        authorization: `Bearer ${apiKey}`,
      },
      {
        method: 'GET',
        pathname: `/api/v1/binders/${binderId}/layout`,
        query: { page: '2', includeMetadata: 'true' },
        body: null,
        authorization: `Bearer ${apiKey}`,
      },
      {
        method: 'POST',
        pathname: `/api/v1/binders/${binderId}/layout/move`,
        query: {},
        body: {
          cardId: 'base1-4',
          language: 'fr',
          copyIndex: 0,
          targetPage: 1,
          targetSlot: 9,
          mode: 'swap',
          expectedSnapshot: 'snap-123',
        },
        authorization: `Bearer ${apiKey}`,
      },
      {
        method: 'PUT',
        pathname: `/api/v1/binders/${binderId}/layout`,
        query: {},
        body: {
          gridPreset: '3x3',
          cardOrder: [
            { cardId: 'base1-4', language: 'fr', copyIndex: 0, copyCount: 1 },
            { cardId: 'base1-25', language: 'en', copyCount: 2 },
          ],
          expectedSnapshot: 'snap-124',
        },
        authorization: `Bearer ${apiKey}`,
      },
    ]);
  } finally {
    await session.close();
  }
});

test('validates binder tool inputs with Zod before making API calls', async () => {
  let requests = 0;
  const api = new LunidexApiClient(
    { LUNIDEX_API_KEY: 'binder-validation-key' },
    async () => {
      requests += 1;
      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    },
  );
  const session = await connectInMemory(api);
  const binderId = '11111111-1111-4111-8111-111111111111';
  try {
    const invalidCalls = [
      { name: 'rename_binder', arguments: { binderId } },
      { name: 'move_binder_cards', arguments: { sourceBinderId: binderId, targetBinderId: binderId, cards: [{ cardId: 'base1-4', language: 'fr' }] } },
      { name: 'add_cards_to_binder', arguments: { binderId, cards: [] } },
      { name: 'move_binder_cards', arguments: { sourceBinderId: binderId, targetBinderId: '22222222-2222-4222-8222-222222222222', cards: [] } },
      { name: 'remove_cards_from_binder', arguments: { binderId, cards: [] } },
      { name: 'get_binder', arguments: { binderId: 'not-a-uuid' } },
      { name: 'create_binder', arguments: { name: '   ' } },
      { name: 'list_binders', arguments: { q: 'x'.repeat(121) } },
      { name: 'set_binder_card_quantity', arguments: { binderId, cardId: 'base1-4', language: 'fr', quantity: 10_000 } },
      { name: 'move_binder_cards', arguments: { sourceBinderId: binderId, targetBinderId: '22222222-2222-4222-8222-222222222222', cards: [{ cardId: 'base1-4', language: 'fr', quantity: 0 }] } },
      { name: 'list_binders', arguments: { unknownField: true } },
      { name: 'get_binder_layout', arguments: { binderId: 'not-a-uuid' } },
      { name: 'get_binder_layout', arguments: { binderId, page: 0 } },
      { name: 'move_binder_card', arguments: { binderId, cardId: 'base1-4', language: 'fr', targetPage: 1, targetSlot: 17 } },
      { name: 'move_binder_card', arguments: { binderId, cardId: 'base1-4', language: 'fr', targetPage: 0, targetSlot: 1 } },
      { name: 'move_binder_card', arguments: { binderId, cardId: 'base1-4', language: 'fr', copyIndex: 9_999, targetPage: 1, targetSlot: 1 } },
      { name: 'set_binder_layout', arguments: { binderId } },
      { name: 'set_binder_layout', arguments: { binderId, expectedSnapshot: 'snap-123' } },
      { name: 'set_binder_layout', arguments: { binderId, gridPreset: '5x5' } },
      { name: 'set_binder_layout', arguments: { binderId, cardOrder: [{ cardId: 'base1-4', language: 'fr', copyCount: 0 }] } },
    ];

    for (const call of invalidCalls) {
      const result = await session.client.callTool(call);
      assert.equal(result.isError, true, `${call.name} should fail validation`);
    }
    assert.equal(requests, 0);
  } finally {
    await session.close();
  }
});

test('surfaces upstream 403, 404, 409, and 422 errors on binder tools and redacts LUNIDEX_API_KEY', async () => {
  const apiKey = `binder-secret-${randomBytes(12).toString('base64url')}`;
  const statuses = [
    { status: 403, code: 'INSUFFICIENT_PERMISSION', message: `Forbidden for ${apiKey}` },
    { status: 404, code: 'NOT_FOUND', message: `Binder not found for ${apiKey}` },
    { status: 409, code: 'STALE_SNAPSHOT', message: `Snapshot mismatch for ${apiKey}` },
    { status: 422, code: 'VALIDATION_ERROR', message: `Invalid card quantity for ${apiKey}` },
  ];
  let callIndex = 0;
  const api = new LunidexApiClient(
    {
      LUNIDEX_API_KEY: apiKey,
      LUNIDEX_API_BASE_URL: 'http://127.0.0.1:43124/api/v1',
    },
    async () => {
      const current = statuses[callIndex++];
      return new Response(
        JSON.stringify({
          error: {
            code: current.code,
            message: current.message,
            details: { secret: apiKey },
          },
        }),
        { status: current.status },
      );
    },
  );
  const session = await connectInMemory(api);
  const binderId = '11111111-1111-4111-8111-111111111111';
  try {
    const calls = [
      { name: 'create_binder', arguments: { name: 'Forbidden Binder' } },
      { name: 'get_binder', arguments: { binderId } },
      { name: 'set_binder_layout', arguments: { binderId, gridPreset: '4x4', expectedSnapshot: 'stale-snap' } },
      { name: 'add_cards_to_binder', arguments: { binderId, cards: [{ cardId: 'base1-4', language: 'fr' }] } },
    ];

    for (let i = 0; i < calls.length; i++) {
      const result = await session.client.callTool(calls[i]);
      const text = textContent(result);
      assert.equal(result.isError, true);
      assert.match(text, new RegExp(statuses[i].code));
      assert.match(text, /\[redacted\]/);
      assert.equal(text.includes(apiKey), false);
      assert.equal(text.includes('details'), false);
    }
    assert.equal(callIndex, 4);
  } finally {
    await session.close();
  }
});

test('maps card search, notes, wishlist and deck tools to the approved account routes', async () => {
  const requests: Array<{
    method: string;
    path: string;
    query: Record<string, string>;
    body: unknown;
  }> = [];
  const api = new LunidexApiClient(
    {
      LUNIDEX_API_KEY: 'local-account-test-key',
      LUNIDEX_API_BASE_URL: 'http://127.0.0.1:43126/api/v1',
    },
    async (input, init) => {
      const url = new URL(String(input));
      requests.push({
        method: init?.method ?? '',
        path: url.pathname,
        query: Object.fromEntries(url.searchParams.entries()),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    },
  );
  const session = await connectInMemory(api);
  const cardId = 'mep-ME001';
  const deckId = 'deck-test_1';
  const binderId = '00000000-0000-4000-8000-000000000003';
  const expectedSnapshot = 'a'.repeat(64);
  try {
    const calls = [
      { name: 'search_card_catalogue', arguments: { q: 'Évoli', language: 'fr', setId: 'sv08.5', page: 2, limit: 10 } },
      { name: 'get_card_note', arguments: { cardId } },
      { name: 'set_card_note', arguments: { cardId, note: '', state: 'wishlist' } },
      { name: 'list_wishlist', arguments: { cursor: 'wishlist-next', limit: 13 } },
      { name: 'set_wishlist_card', arguments: { cardId, present: false } },
      { name: 'list_decks', arguments: { cursor: 'deck-next', limit: 14 } },
      { name: 'get_deck', arguments: { deckId } },
      { name: 'create_deck', arguments: { name: ' Battles ' } },
      { name: 'rename_deck', arguments: { deckId, name: 'Testing', expectedSnapshot } },
      { name: 'delete_deck', arguments: { deckId, confirm: true, expectedSnapshot } },
      { name: 'set_deck_card_quantity', arguments: { deckId, cardId, language: 'fr', quantity: 0, expectedSnapshot } },
      { name: 'delete_binder', arguments: { binderId, confirm: true, expectedSnapshot } },
      { name: 'get_sealed_alias', arguments: { productId: 895551 } },
      { name: 'set_sealed_alias', arguments: { productId: 895551, alias: 'ETB cadeau' } },
      { name: 'set_sealed_alias', arguments: { productId: 895551, alias: null } },
    ];
    for (const call of calls) {
      const result = await session.client.callTool(call);
      assert.equal(result.isError ?? false, false, call.name);
    }
    assert.deepEqual(requests, [
      {
        method: 'GET',
        path: '/api/v1/cards/catalogue',
        query: { q: 'Évoli', language: 'fr', setId: 'sv08.5', page: '2', limit: '10' },
        body: undefined,
      },
      { method: 'GET', path: '/api/v1/cards/mep-ME001/note', query: {}, body: undefined },
      { method: 'PUT', path: '/api/v1/cards/mep-ME001/note', query: {}, body: { note: '', state: 'wishlist' } },
      { method: 'GET', path: '/api/v1/wishlist', query: { cursor: 'wishlist-next', limit: '13' }, body: undefined },
      { method: 'PUT', path: '/api/v1/wishlist/mep-ME001', query: {}, body: { present: false } },
      { method: 'GET', path: '/api/v1/decks', query: { cursor: 'deck-next', limit: '14' }, body: undefined },
      { method: 'GET', path: '/api/v1/decks/deck-test_1', query: {}, body: undefined },
      { method: 'POST', path: '/api/v1/decks', query: {}, body: { name: 'Battles' } },
      { method: 'PATCH', path: '/api/v1/decks/deck-test_1', query: {}, body: { name: 'Testing', expectedSnapshot } },
      { method: 'DELETE', path: '/api/v1/decks/deck-test_1', query: {}, body: { confirm: true, expectedSnapshot } },
      {
        method: 'PUT',
        path: '/api/v1/decks/deck-test_1/cards/mep-ME001',
        query: {},
        body: { language: 'fr', quantity: 0, expectedSnapshot },
      },
      {
        method: 'DELETE',
        path: `/api/v1/binders/${binderId}`,
        query: {},
        body: { confirm: true, expectedSnapshot },
      },
      { method: 'GET', path: '/api/v1/sealed/aliases/895551', query: {}, body: undefined },
      { method: 'PUT', path: '/api/v1/sealed/aliases/895551', query: {}, body: { alias: 'ETB cadeau' } },
      { method: 'PUT', path: '/api/v1/sealed/aliases/895551', query: {}, body: { alias: null } },
    ]);

    const invalidCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [
      { name: 'search_card_catalogue', arguments: { q: 'Évoli', limit: 51 } },
      { name: 'search_card_catalogue', arguments: { language: 'fr' } },
      { name: 'set_card_note', arguments: { cardId, note: 42 } },
      { name: 'set_wishlist_card', arguments: { cardId, present: 'false' } },
      { name: 'delete_deck', arguments: { deckId } },
      { name: 'delete_deck', arguments: { deckId, confirm: false } },
      { name: 'delete_binder', arguments: { binderId, confirm: false } },
      { name: 'get_sealed_alias', arguments: { productId: 2_147_483_648 } },
      { name: 'set_sealed_alias', arguments: { productId: 2_147_483_648, alias: 'Too large' } },
      { name: 'set_sealed_alias', arguments: { productId: 895551 } },
      { name: 'set_sealed_alias', arguments: { productId: 895551, alias: 'x'.repeat(513) } },
      { name: 'set_deck_card_quantity', arguments: { deckId, cardId, language: 'fr', quantity: 61 } },
      { name: 'get_deck', arguments: { deckId: 'invalid id' } },
    ];
    for (const call of invalidCalls) {
      assert.equal((await session.client.callTool(call)).isError, true, call.name);
    }
    assert.equal(requests.length, calls.length, 'Rejected arguments do not reach Lunidex.');
  } finally {
    await session.close();
  }
});

test('requires a fresh snapshot from the matching resource before dispatching either deletion', async () => {
  const fresh = 'a'.repeat(64);
  const stale = 'b'.repeat(64);
  const targets = [
    { idField: 'deckId', id: 'deck-test_1', kind: 'deck', route: 'decks', conflict: 'CONFLICT' },
    { idField: 'binderId', id: '00000000-0000-4000-8000-000000000003', kind: 'binder', route: 'binders', conflict: 'STATE_CONFLICT' },
  ];
  const requests: Array<{ method: string | undefined; path: string; body?: Record<string, unknown> }> = [];
  const api = new LunidexApiClient(
    { LUNIDEX_API_KEY: 'deletion-test-key', LUNIDEX_API_BASE_URL: 'http://127.0.0.1:43126/api/v1' },
    async (input, init) => {
      const path = new URL(String(input)).pathname;
      const target = targets.find((entry) => path === `/api/v1/${entry.route}/${entry.id}`);
      assert.ok(target);
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      requests.push({ method: init?.method, path, body });
      if (init?.method === 'GET') {
        const data = target.kind === 'deck'
          ? { data: { deck: { id: target.id, name: 'Deck fixture' }, snapshot: fresh } }
          : { data: { binder: { id: target.id, name: 'Binder fixture' } }, meta: { snapshot: fresh } };
        return new Response(JSON.stringify(data));
      }
      assert.equal(init?.method, 'DELETE');
      if (body?.expectedSnapshot !== fresh) {
        return new Response(JSON.stringify({
          error: { code: target.conflict, message: 'Read the updated resource before deleting.' },
        }), { status: 409 });
      }
      return new Response(JSON.stringify({ data: { [target.idField]: target.id } }));
    },
  );
  const session = await connectInMemory(api);
  try {
    const { tools } = await session.client.listTools();
    for (const target of targets) {
      const identifier = { [target.idField]: target.id };
      const name = `delete_${target.kind}`;
      assert.ok(tools.find((tool) => tool.name === name)?.inputSchema.required?.includes('expectedSnapshot'));
      const path = `/api/v1/${target.route}/${target.id}`;
      for (const args of [
        { ...identifier, confirm: true },
        { ...identifier, confirm: true, expectedSnapshot: '' },
        { ...identifier, confirm: true, expectedSnapshot: ' ' },
        { ...identifier, expectedSnapshot: fresh },
      ]) {
        const before = requests.length;
        const rejected = await session.client.callTool({ name, arguments: args });
        assert.equal(rejected.isError, true, name);
        assert.equal(requests.length, before, `${name} must not dispatch invalid input`);
      }

      const before = requests.length;
      const conflict = await session.client.callTool({
        name, arguments: { ...identifier, confirm: true, expectedSnapshot: stale },
      });
      assert.equal(conflict.isError, true);
      assert.equal(JSON.parse(textContent(conflict)).error.code, target.conflict);
      assert.equal(requests.length, before + 1, 'The stale deletion must not be retried.');

      const read = await session.client.callTool({ name: `get_${target.kind}`, arguments: identifier });
      const view = JSON.parse(textContent(read));
      const expectedSnapshot = target.kind === 'deck' ? view.data.snapshot : view.meta.snapshot;
      assert.equal(expectedSnapshot, fresh);
      const success = await session.client.callTool({ name, arguments: { ...identifier, confirm: true, expectedSnapshot } });
      assert.equal(success.isError ?? false, false);
      assert.deepEqual(requests.slice(-2), [
        { method: 'GET', path, body: undefined },
        { method: 'DELETE', path, body: { confirm: true, expectedSnapshot: fresh } },
      ]);
    }
  } finally {
    await session.close();
  }
});
