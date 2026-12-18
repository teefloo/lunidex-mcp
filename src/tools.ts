import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { LunidexApiClient, type Query, toPublicError } from './api.js';

const cursorSchema = z.string().optional();
const languageSchema = z.string().min(1);
const productIdSchema = z.number().int().safe().min(1);
const sealedAliasProductIdSchema = productIdSchema.max(2_147_483_647);
const cardIdSchema = z.string().min(1);
const accountCardIdSchema = z.string().trim().max(128)
  .regex(/^[a-z0-9][a-z0-9._:-]*-[a-z0-9][a-z0-9._:-]*$/i);
const tcgLanguageSchema = z.enum([
  'en', 'fr', 'es', 'it', 'pt', 'pt-br', 'pt-pt', 'de', 'nl', 'pl', 'ru',
  'ja', 'ko', 'zh-tw', 'id', 'th', 'zh-cn',
]);
const accountListSchema = z.object({ cursor: cursorSchema, limit: z.number().int().min(1).max(100).optional() }).strict();
const accountListQuery = (input: Record<string, unknown>): Query => ({
  cursor: input.cursor as string | undefined,
  limit: input.limit as number | undefined,
});
const deckIdSchema = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/);
const deckNameSchema = z.string().trim().min(1).max(120);
const deckSnapshotSchema = z.string().regex(/^[a-f0-9]{64}$/);
const binderIdSchema = z.uuid();
const transactionIdSchema = z.uuid();
const cardVariantSchema = z.enum(['unspecified', 'normal', 'reverse', 'holo']);
const safeNonNegativeIntegerSchema = z.number().int().safe().min(0);
const sealedLotSelectionSchema = z.object({
  lotId: z.string().min(1).max(128),
  quantity: z.number().int().safe().min(1),
}).strict();
const sealedExchangeGiveSchema = z
  .object({
    cardmarketProductId: productIdSchema,
    language: z.enum(['unknown', 'en', 'fr', 'es', 'de', 'it', 'ja']),
    quantity: z.number().int().safe().min(1),
    selections: z.array(sealedLotSelectionSchema).max(1_000).optional(),
  })
  .strict();
const sealedTransactionDraftSchema = z
  .object({
    kind: z.enum(['buy', 'sell', 'exchange']),
    cardmarketProductId: productIdSchema,
    language: z.enum(['unknown', 'en', 'fr', 'es', 'de', 'it', 'ja']),
    date: z.iso.date(),
    quantity: z.number().int().safe().min(1),
    unitPriceCents: safeNonNegativeIntegerSchema.optional(),
    feesCents: safeNonNegativeIntegerSchema.optional(),
    shippingCents: safeNonNegativeIntegerSchema.optional(),
    discountCents: safeNonNegativeIntegerSchema.optional(),
    paymentFeesCents: safeNonNegativeIntegerSchema.optional(),
    otherCostsCents: safeNonNegativeIntegerSchema.optional(),
    platform: z.string().max(512).optional(),
    counterparty: z.string().max(512).optional(),
    storage: z.string().max(512).optional(),
    notes: z.string().max(4000).optional(),
    selections: z.array(sealedLotSelectionSchema).max(1_000).optional(),
    exchangeGive: sealedExchangeGiveSchema.optional(),
    exchangeGives: z.array(sealedExchangeGiveSchema).min(1).max(100).optional(),
    allocationMethod: z.enum(['fifo', 'manual']).optional(),
  })
  .strict()
  .superRefine((draft, context) => {
    if (draft.exchangeGives && draft.selections?.length) {
      context.addIssue({
        code: 'custom',
        path: ['selections'],
        message: 'For exchangeGives, add manual lot selections to each give leg.',
      });
    }
  });
const catalogueQuerySchema = z
  .string()
  .describe('Optional catalogue search text, limited to 150 Unicode code points.')
  .refine((value) => Array.from(value).length <= 150, {
    message: 'Search query must be at most 150 Unicode code points.',
  })
  .optional();

function jsonResult(value: unknown, api: LunidexApiClient) {
  return {
    content: [{ type: 'text' as const, text: api.redact(JSON.stringify(value)) }],
  };
}

function jsonFailure(error: unknown, api: LunidexApiClient) {
  return {
    content: [{
      type: 'text' as const,
      text: api.redact(JSON.stringify({ error: toPublicError(error) })),
    }],
    isError: true,
  };
}

function readTool(
  api: LunidexApiClient,
  path: (input: Record<string, unknown>) => string,
  query: (input: Record<string, unknown>) => Query = () => ({}),
) {
  return async (input: Record<string, unknown>) => {
    try {
      return jsonResult(await api.get(path(input), query(input)), api);
    } catch (error) {
      return jsonFailure(error, api);
    }
  };
}

function writeTool(
  api: LunidexApiClient,
  action: (input: Record<string, unknown>) => Promise<unknown>,
) {
  return async (input: Record<string, unknown>) => {
    try {
      return jsonResult(await action(input), api);
    } catch (error) {
      return jsonFailure(error, api);
    }
  };
}

export function registerLunidexTools(server: McpServer, api = new LunidexApiClient()): void {
  server.registerTool(
    'get_me',
    {
      description: 'Read the authenticated Lunidex account profile.',
      inputSchema: z.object({}).strict(),
    },
    readTool(api, () => 'me'),
  );

  server.registerTool(
    'get_summary',
    {
      description: 'Read the authenticated Lunidex account summary and statistics.',
      inputSchema: z.object({}).strict(),
    },
    readTool(api, () => 'summary'),
  );

  server.registerTool(
    'list_cards',
    {
      description: 'List this Lunidex account’s card holdings.',
      inputSchema: z
        .object({
          cursor: cursorSchema,
          limit: z.number().int().min(1).max(100).optional(),
          language: languageSchema.optional(),
          set: z.string().min(1).optional(),
        })
        .strict(),
    },
    readTool(api, () => 'cards', (input) => ({
      cursor: input.cursor as string | undefined,
      limit: input.limit as number | undefined,
      language: input.language as string | undefined,
      set: input.set as string | undefined,
    })),
  );

  server.registerTool(
    'get_card',
    {
      description: 'Read metadata and holdings for a card in your collection. If the card is not owned, use search_card_catalogue for basic catalogue metadata instead.',
      inputSchema: z
        .object({ cardId: cardIdSchema, language: languageSchema.optional() })
        .strict(),
    },
    readTool(
      api,
      (input) => `cards/${encodeURIComponent(input.cardId as string)}`,
      (input) => ({ language: input.language as string | undefined }),
    ),
  );

  server.registerTool(
    'search_sealed_catalogue',
    {
      description: 'Search the read-only Lunidex sealed product catalogue.',
      inputSchema: z
        .object({ q: catalogueQuerySchema, cursor: cursorSchema })
        .strict(),
    },
    readTool(api, () => 'sealed/catalogue', (input) => ({
      q: input.q as string | undefined,
      cursor: input.cursor as string | undefined,
    })),
  );

  server.registerTool(
    'list_sealed_positions',
    {
      description: 'List this Lunidex account’s sealed product positions.',
      inputSchema: z
        .object({
          cursor: cursorSchema,
          limit: z.number().int().min(1).max(100).optional(),
          language: z.enum(['unknown', 'en', 'fr', 'es', 'de', 'it', 'ja']).optional(),
          productId: productIdSchema.optional(),
        })
        .strict(),
    },
    readTool(api, () => 'sealed/positions', (input) => ({
      cursor: input.cursor as string | undefined,
      limit: input.limit as number | undefined,
      language: input.language as string | undefined,
      productId: input.productId as number | undefined,
    })),
  );

  server.registerTool(
    'get_sealed_position',
    {
      description: 'Read one sealed product position for this Lunidex account. Use includeLots to look up remaining lot IDs for manual sell or exchange allocation.',
      inputSchema: z.object({ productId: productIdSchema, includeLots: z.boolean().optional() }).strict(),
    },
    readTool(
      api,
      (input) => `sealed/positions/${String(input.productId)}`,
      (input) => ({ includeLots: input.includeLots as boolean | undefined }),
    ),
  );

  server.registerTool(
    'list_sealed_transactions',
    {
      description: 'List this Lunidex account’s sealed product transactions.',
      inputSchema: z
        .object({
          cursor: cursorSchema,
          limit: z.number().int().min(1).max(100).optional(),
          language: languageSchema.optional(),
          productId: productIdSchema.optional(),
          type: z.enum(['buy', 'sell', 'exchange']).optional(),
          includeVoided: z.boolean().optional(),
          voided: z.boolean().optional(),
        })
        .strict(),
    },
    readTool(api, () => 'sealed/transactions', (input) => ({
      cursor: input.cursor as string | undefined,
      limit: input.limit as number | undefined,
      language: input.language as string | undefined,
      productId: input.productId as number | undefined,
      type: input.type as string | undefined,
      includeVoided: input.includeVoided as boolean | undefined,
      voided: input.voided as boolean | undefined,
    })),
  );

  server.registerTool(
    'get_sealed_transaction',
    {
      description: 'Read one sealed transaction for this Lunidex account.',
      inputSchema: z.object({ id: transactionIdSchema }).strict(),
    },
    readTool(api, (input) => `sealed/transactions/${encodeURIComponent(input.id as string)}`),
  );

  server.registerTool(
    'set_card_quantity',
    {
      description:
        'Set the absolute quantity of a card owned by this Lunidex account. Requires an API key with read_write permission; quantity 0 removes the holding.',
      inputSchema: z
        .object({
          cardId: cardIdSchema,
          language: z.string().min(1),
          variant: z.enum(['unspecified', 'normal', 'reverse', 'holo']),
          quantity: z.number().int().safe().min(0).max(10_000),
        })
        .strict(),
    },
    writeTool(api, (input) =>
      api.put(`cards/${encodeURIComponent(input.cardId as string)}`, {
        language: input.language,
        variant: input.variant,
        quantity: input.quantity,
      }),
    ),
  );

  server.registerTool(
    'create_sealed_transaction',
    {
      description:
        'Create a sealed product transaction. Requires a read_write API key, the current expectedRevision, and a caller-generated Idempotency-Key (8–200 characters) that can be reused to safely retry the same creation.',
      inputSchema: sealedTransactionDraftSchema
        .extend({
          expectedRevision: z.number().int().safe().min(0),
          idempotencyKey: z
            .string()
            .trim()
            .min(8)
            .max(200)
            .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), {
              message: 'Idempotency key must not contain control characters.',
            }),
        })
        .strict(),
    },
    writeTool(api, (input) => {
      const { idempotencyKey, ...body } = input;
      return api.post('sealed/transactions', body, { idempotencyKey: idempotencyKey as string });
    }),
  );

  server.registerTool(
    'update_sealed_transaction',
    {
      description:
        'Replace a sealed transaction draft. Requires a read_write API key, the transaction UUID, its current revision, and the latest account expectedRevision. Read the existing draft first and include any details to keep (including platform, counterparty, storage and notes). An empty string clears a text field.',
      inputSchema: sealedTransactionDraftSchema
        .extend({
          id: transactionIdSchema,
          revision: z.number().int().safe().min(1),
          expectedRevision: z.number().int().safe().min(0),
        })
        .strict(),
    },
    writeTool(api, (input) => {
      const { id, ...body } = input;
      return api.patch(`sealed/transactions/${encodeURIComponent(id as string)}`, body);
    }),
  );

  server.registerTool(
    'void_sealed_transaction',
    {
      description:
        'Void a sealed transaction. Requires a read_write API key, the transaction UUID, its current revision, and the latest account expectedRevision.',
      inputSchema: z
        .object({
          id: transactionIdSchema,
          revision: z.number().int().safe().min(1),
          expectedRevision: z.number().int().safe().min(0),
        })
        .strict(),
    },
    writeTool(api, (input) => {
      const { id, revision, expectedRevision } = input;
      return api.post(`sealed/transactions/${encodeURIComponent(id as string)}/void`, {
        revision,
        expectedRevision,
      });
    }),
  );

  server.registerTool(
    'list_binders',
    {
      description:
        'List this Lunidex account’s binders. Use the optional q parameter to search binders by name and retrieve a binderId before calling get_binder or binder write tools.',
      inputSchema: z
        .object({
          q: z.string().max(120).optional(),
          cursor: cursorSchema,
          limit: z.number().int().min(1).max(100).optional(),
        })
        .strict(),
    },
    readTool(api, () => 'binders', (input) => ({
      q: input.q as string | undefined,
      cursor: input.cursor as string | undefined,
      limit: input.limit as number | undefined,
    })),
  );

  server.registerTool(
    'get_binder',
    {
      description:
        'Read one binder’s details and paginated cards for this Lunidex account. Call list_binders first if you need to look up the binderId by name.',
      inputSchema: z
        .object({
          binderId: binderIdSchema,
          cursor: cursorSchema,
          limit: z.number().int().min(1).max(100).optional(),
          language: languageSchema.optional(),
          q: z.string().max(120).optional(),
        })
        .strict(),
    },
    readTool(
      api,
      (input) => `binders/${encodeURIComponent(input.binderId as string)}`,
      (input) => ({
        cursor: input.cursor as string | undefined,
        limit: input.limit as number | undefined,
        language: input.language as string | undefined,
        q: input.q as string | undefined,
      }),
    ),
  );

  server.registerTool(
    'create_binder',
    {
      description:
        'Create a new binder in this Lunidex account. Requires a read_write API key. Returns the created binder including its binderId for subsequent add_cards_to_binder calls.',
      inputSchema: z
        .object({
          name: z.string().trim().min(1).max(120),
          description: z.string().max(2000).optional(),
        })
        .strict(),
    },
    writeTool(api, (input) => api.post('binders', input)),
  );

  server.registerTool(
    'rename_binder',
    {
      description:
        'Update a binder’s name and/or description. Requires a read_write API key and at least one of name or description. Use list_binders with q if you only know the current binder name.',
      inputSchema: z
        .object({
          binderId: binderIdSchema,
          name: z.string().trim().min(1).max(120).optional(),
          description: z.string().max(2000).optional(),
        })
        .strict()
        .superRefine((data, context) => {
          if (data.name === undefined && data.description === undefined) {
            context.addIssue({
              code: 'custom',
              message: 'Provide at least one of name or description to update a binder.',
            });
          }
        }),
    },
    writeTool(api, (input) => {
      const { binderId, ...body } = input;
      return api.patch(`binders/${encodeURIComponent(binderId as string)}`, body);
    }),
  );

  server.registerTool(
    'add_cards_to_binder',
    {
      description:
        'Add up to 100 cards to a binder in a single call. Requires a read_write API key. If you only know the binder name, call list_binders with q first to get the binderId; use onDuplicate ("increment", "set", or "skip") and optional syncCollection to control duplicate and collection behavior.',
      inputSchema: z
        .object({
          binderId: binderIdSchema,
          cards: z
            .array(
              z
                .object({
                  cardId: cardIdSchema,
                  language: languageSchema,
                  variant: cardVariantSchema.optional(),
                  quantity: z.number().int().safe().min(0).max(9999).optional(),
                })
                .strict(),
            )
            .min(1)
            .max(100),
          onDuplicate: z.enum(['increment', 'set', 'skip']).optional(),
          syncCollection: z.boolean().optional(),
        })
        .strict(),
    },
    writeTool(api, (input) => {
      const { binderId, ...body } = input;
      return api.post(`binders/${encodeURIComponent(binderId as string)}/cards`, body);
    }),
  );

  server.registerTool(
    'set_binder_card_quantity',
    {
      description:
        'Set the absolute quantity (0–9999) of one card in a binder. Requires a read_write API key; quantity 0 removes the card from the binder. For adding multiple cards at once, prefer add_cards_to_binder.',
      inputSchema: z
        .object({
          binderId: binderIdSchema,
          cardId: cardIdSchema,
          language: languageSchema,
          quantity: z.number().int().safe().min(0).max(9999),
          variant: cardVariantSchema.optional(),
          syncCollection: z.boolean().optional(),
        })
        .strict(),
    },
    writeTool(api, (input) => {
      const { binderId, cardId, ...body } = input;
      return api.put(
        `binders/${encodeURIComponent(binderId as string)}/cards/${encodeURIComponent(cardId as string)}`,
        body,
      );
    }),
  );

  server.registerTool(
    'move_binder_cards',
    {
      description:
        'Move up to 100 cards from sourceBinderId to a different targetBinderId in one call. Requires a read_write API key. Use list_binders first if you need to resolve binder names to UUIDs.',
      inputSchema: z
        .object({
          sourceBinderId: binderIdSchema,
          targetBinderId: binderIdSchema,
          cards: z
            .array(
              z
                .object({
                  cardId: cardIdSchema,
                  language: languageSchema,
                  quantity: z.number().int().safe().min(1).max(9999).optional(),
                })
                .strict(),
            )
            .min(1)
            .max(100),
        })
        .strict()
        .superRefine((data, context) => {
          if (data.sourceBinderId === data.targetBinderId) {
            context.addIssue({
              code: 'custom',
              path: ['targetBinderId'],
              message: 'targetBinderId must be different from sourceBinderId.',
            });
          }
        }),
    },
    writeTool(api, (input) => {
      const { sourceBinderId, ...body } = input;
      return api.post(`binders/${encodeURIComponent(sourceBinderId as string)}/cards/move`, body);
    }),
  );

  server.registerTool(
    'remove_cards_from_binder',
    {
      description:
        'Remove up to 100 cards from a binder in one call. Requires a read_write API key. Use list_binders first if you need to look up the binderId by name.',
      inputSchema: z
        .object({
          binderId: binderIdSchema,
          cards: z
            .array(
              z
                .object({
                  cardId: cardIdSchema,
                  language: languageSchema,
                })
                .strict(),
            )
            .min(1)
            .max(100),
        })
        .strict(),
    },
    writeTool(api, (input) => {
      const { binderId, ...body } = input;
      return api.post(`binders/${encodeURIComponent(binderId as string)}/cards/remove`, body);
    }),
  );

  server.registerTool(
    'get_binder_layout',
    {
      description:
        'Read the page-by-page layout, grid preset (2x2, 3x3, 4x3, 4x4), slots, and current snapshot token of a binder. Pass includeMetadata: true when planning a reorganization so each occupied slot includes card metadata alongside free/occupied slot positions, and pass page (1-based) to inspect a single page. Use the returned snapshot as expectedSnapshot in set_binder_layout or move_binder_card, then call get_binder_layout again to verify the updated layout.',
      inputSchema: z
        .object({
          binderId: binderIdSchema,
          page: z.number().int().safe().min(1).optional(),
          includeMetadata: z.boolean().optional(),
        })
        .strict(),
    },
    readTool(
      api,
      (input) => `binders/${encodeURIComponent(input.binderId as string)}/layout`,
      (input) => ({
        page: input.page as number | undefined,
        includeMetadata: input.includeMetadata as boolean | undefined,
      }),
    ),
  );

  server.registerTool(
    'move_binder_card',
    {
      description:
        'Move a single card copy in a binder layout to targetPage (1-based) and targetSlot (1–16) using mode ("insert" or "swap"). Requires a read_write API key. Call get_binder_layout first (with includeMetadata: true if inspecting cards) to check free/occupied slots and obtain the current snapshot, pass it as expectedSnapshot for optimistic concurrency (409 on mismatch), and call get_binder_layout afterwards to verify the result. For bulk reordering or changing gridPreset, prefer set_binder_layout.',
      inputSchema: z
        .object({
          binderId: binderIdSchema,
          cardId: cardIdSchema,
          language: languageSchema,
          copyIndex: z.number().int().safe().min(0).max(9_998).optional(),
          targetPage: z.number().int().safe().min(1),
          targetSlot: z.number().int().safe().min(1).max(16),
          mode: z.enum(['insert', 'swap']).optional(),
          expectedSnapshot: z.string().min(1).max(128).optional(),
        })
        .strict(),
    },
    writeTool(api, (input) => {
      const { binderId, ...body } = input;
      return api.post(`binders/${encodeURIComponent(binderId as string)}/layout/move`, body);
    }),
  );

  server.registerTool(
    'set_binder_layout',
    {
      description:
        'Update a binder’s gridPreset ("2x2", "3x3", "4x3", "4x4") and/or full cardOrder in one call. Requires a read_write API key and at least one of gridPreset or cardOrder. Recommended workflow: call get_binder_layout with includeMetadata: true first to inspect free/occupied slots, card metadata, and the current snapshot; compute the new order; pass expectedSnapshot to set_binder_layout (409 on mismatch); then call get_binder_layout again to verify the final layout. For moving a single card copy, use move_binder_card.',
      inputSchema: z
        .object({
          binderId: binderIdSchema,
          gridPreset: z.enum(['2x2', '3x3', '4x3', '4x4']).optional(),
          cardOrder: z
            .array(
              z
                .object({
                  cardId: cardIdSchema,
                  language: languageSchema,
                  copyIndex: z.number().int().safe().min(0).max(9_998).optional(),
                  copyCount: z.number().int().safe().min(1).max(9_999).optional(),
                })
                .strict(),
            )
            .max(10_000)
            .optional(),
          expectedSnapshot: z.string().min(1).max(128).optional(),
        })
        .strict()
        .superRefine((data, context) => {
          if (data.gridPreset === undefined && data.cardOrder === undefined) {
            context.addIssue({
              code: 'custom',
              message: 'Provide at least one of gridPreset or cardOrder to update a binder layout.',
            });
          }
        }),
    },
    writeTool(api, (input) => {
      const { binderId, ...body } = input;
      return api.put(`binders/${encodeURIComponent(binderId as string)}/layout`, body);
    }),
  );

  server.registerTool(
    'search_card_catalogue',
    {
      description:
        'Find a card ID and basic metadata in the Lunidex catalogue whether or not you own the card. Search by card name, number, ID or setId. Results use the requested language (default en) without cross-language fallback.',
      annotations: { readOnlyHint: true },
      inputSchema: z
        .object({
          q: z.string().trim().min(1).max(150).optional(),
          setId: z.string().trim().max(128).regex(/^[a-z0-9][a-z0-9._-]*$/i).optional(),
          language: tcgLanguageSchema.optional(),
          page: z.number().int().min(1).max(100).optional(),
          limit: z.number().int().min(1).max(50).optional(),
        })
        .strict()
        .refine(({ q, setId }) => q !== undefined || setId !== undefined, {
          message: 'Provide q, setId, or both.',
        }),
    },
    readTool(api, () => 'cards/catalogue', (input) => ({
      q: input.q as string | undefined,
      setId: input.setId as string | undefined,
      language: input.language as string | undefined,
      page: input.page as number | undefined,
      limit: input.limit as number | undefined,
    })),
  );

  server.registerTool(
    'get_card_note',
    {
      description: 'Read your private note for a card and its owned or wishlist context.',
      annotations: { readOnlyHint: true },
      inputSchema: z.object({ cardId: accountCardIdSchema }).strict(),
    },
    readTool(api, (input) => `cards/${encodeURIComponent(input.cardId as string)}/note`),
  );

  server.registerTool(
    'set_card_note',
    {
      description:
        'Set or clear your private note for a card without changing its holdings. An empty note clears it. Requires a read_write key. Optionally choose an owned or wishlist context.',
      annotations: { idempotentHint: true, destructiveHint: true },
      inputSchema: z
        .object({
          cardId: accountCardIdSchema,
          note: z.string().max(4000),
          state: z.enum(['owned', 'wishlist']).optional(),
        })
        .strict(),
    },
    writeTool(api, (input) => {
      const { cardId, ...body } = input;
      return api.put(`cards/${encodeURIComponent(cardId as string)}/note`, body);
    }),
  );

  server.registerTool(
    'list_wishlist',
    {
      description: 'List card IDs on your private wishlist, with optional pagination.',
      annotations: { readOnlyHint: true },
      inputSchema: accountListSchema,
    },
    readTool(api, () => 'wishlist', accountListQuery),
  );

  server.registerTool(
    'set_wishlist_card',
    {
      description:
        'Add or remove one card from your wishlist without affecting your holdings. Set present to true to add or false to remove. Requires a read_write key.',
      annotations: { idempotentHint: true, destructiveHint: true },
      inputSchema: z.object({ cardId: accountCardIdSchema, present: z.boolean() }).strict(),
    },
    writeTool(api, (input) =>
      api.put(`wishlist/${encodeURIComponent(input.cardId as string)}`, { present: input.present }),
    ),
  );

  server.registerTool(
    'list_decks',
    {
      description: 'List your saved TCG decks, including deck IDs and their cards, with optional pagination.',
      annotations: { readOnlyHint: true },
      inputSchema: accountListSchema,
    },
    readTool(api, () => 'decks', accountListQuery),
  );

  server.registerTool(
    'get_deck',
    {
      description: 'Read one of your saved TCG decks and its current snapshot. Pass the snapshot to subsequent deck writes to reject changes against an older version.',
      annotations: { readOnlyHint: true },
      inputSchema: z.object({ deckId: deckIdSchema }).strict(),
    },
    readTool(api, (input) => `decks/${encodeURIComponent(input.deckId as string)}`),
  );

  server.registerTool(
    'create_deck',
    {
      description: 'Create an empty TCG deck in your account. Requires a read_write key.',
      annotations: { destructiveHint: false },
      inputSchema: z.object({ name: deckNameSchema }).strict(),
    },
    writeTool(api, (input) => api.post('decks', input)),
  );

  server.registerTool(
    'rename_deck',
    {
      description: 'Rename one of your TCG decks. Requires a read_write key. Prefer expectedSnapshot from get_deck.',
      annotations: { idempotentHint: true, destructiveHint: true },
      inputSchema: z
        .object({ deckId: deckIdSchema, name: deckNameSchema, expectedSnapshot: deckSnapshotSchema.optional() })
        .strict(),
    },
    writeTool(api, (input) => {
      const { deckId, ...body } = input;
      return api.patch(`decks/${encodeURIComponent(deckId as string)}`, body);
    }),
  );

  server.registerTool(
    'delete_deck',
    {
      description:
        'Permanently delete one saved TCG deck, not its cards in your collection. Read this exact deck with get_deck and pass the fresh data.snapshot as expectedSnapshot. Requires a read_write key and explicit user confirmation before passing confirm: true. If the deck changed, read it again and reconfirm before retrying.',
      annotations: { destructiveHint: true },
      inputSchema: z
        .object({ deckId: deckIdSchema, confirm: z.literal(true), expectedSnapshot: deckSnapshotSchema })
        .strict(),
    },
    writeTool(api, (input) => {
      const { deckId, ...body } = input;
      return api.delete(`decks/${encodeURIComponent(deckId as string)}`, body);
    }),
  );

  server.registerTool(
    'set_deck_card_quantity',
    {
      description:
        'Set an absolute card quantity in one of your TCG decks; use 0 to remove it from the deck only. Requires a read_write key. Lunidex enforces the deck capacity and per-card limits. Prefer expectedSnapshot from get_deck.',
      annotations: { idempotentHint: true, destructiveHint: true },
      inputSchema: z
        .object({
          deckId: deckIdSchema,
          cardId: accountCardIdSchema,
          language: tcgLanguageSchema,
          quantity: z.number().int().min(0).max(60),
          expectedSnapshot: deckSnapshotSchema.optional(),
        })
        .strict(),
    },
    writeTool(api, (input) => {
      const { deckId, cardId, ...body } = input;
      return api.put(`decks/${encodeURIComponent(deckId as string)}/cards/${encodeURIComponent(cardId as string)}`, body);
    }),
  );

  server.registerTool(
    'delete_binder',
    {
      description:
        'Permanently delete one binder and its layout, not its cards in your collection. Read this exact binder with get_binder and pass the fresh meta.snapshot as expectedSnapshot. Requires a read_write key and explicit user confirmation before passing confirm: true. If the binder changed, read it again and reconfirm before retrying.',
      annotations: { destructiveHint: true },
      inputSchema: z
        .object({
          binderId: binderIdSchema,
          confirm: z.literal(true),
          expectedSnapshot: z.string().trim().min(1).max(128),
        })
        .strict(),
    },
    writeTool(api, (input) => {
      const { binderId, ...body } = input;
      return api.delete(`binders/${encodeURIComponent(binderId as string)}`, body);
    }),
  );

  server.registerTool(
    'get_sealed_alias',
    {
      description: 'Read your private display name for a sealed product; null means the catalogue name is used.',
      annotations: { readOnlyHint: true },
      inputSchema: z.object({ productId: sealedAliasProductIdSchema }).strict(),
    },
    readTool(api, (input) => `sealed/aliases/${String(input.productId)}`),
  );

  server.registerTool(
    'set_sealed_alias',
    {
      description:
        'Set your private display name for a sealed product without changing its holdings or transactions. Pass null or an empty string to restore the catalogue name. Requires a read_write key.',
      annotations: { idempotentHint: true, destructiveHint: true },
      inputSchema: z.object({ productId: sealedAliasProductIdSchema, alias: z.string().trim().max(512).nullable() }).strict(),
    },
    writeTool(api, (input) => api.put(`sealed/aliases/${String(input.productId)}`, { alias: input.alias })),
  );
}
