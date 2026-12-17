# Lunidex MCP server

A [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server that lets MCP clients read Lunidex account data and make the account updates supported by the Lunidex API. It runs over stdio by default and also supports stateless Streamable HTTP at `/mcp`. HTTP requests use the calling user's Lunidex API key from the `Authorization: Bearer <key>` header and forward it to `https://lunidex.app/api/v1`.

## Features

- Read account details, card holdings, binders, sealed product positions, and transactions.
- Set card quantities, manage binders and their cards, and create, update, or void sealed product transactions.
- Read the public Lunidex OpenAPI document through the `lunidex://api/openapi` resource.
- In stdio mode, keep the API key in the MCP host's server environment; in HTTP mode, each caller supplies their own key in the Authorization header.
- Redact API keys from successful tool results, upstream error messages, and server output.

## Requirements

- Node.js 22.13 or newer
- npm

Install dependencies and build the server:

```sh
npm ci
npm run build
```

## Connect an MCP client

1. Create a Lunidex API key. Use a `read_write` key for all tools; a read-only key can call read tools, while Lunidex will reject writes.
2. Build the project with the commands above.
3. Copy the server entry from [`config/mcp-client.example.json`](config/mcp-client.example.json) into your MCP client configuration. Replace the example path with the absolute path to this repository's `dist/index.js`, then provide `LUNIDEX_API_KEY` through the host's server environment or secret storage.
4. Restart or reconnect the MCP client so it launches the server.

The example configuration uses `node` to run the built server. The server communicates over stdio: standard output is reserved for MCP messages, so startup messages and API data are not printed there.

> [!WARNING]
> Write tools change data in the authenticated Lunidex account. Review write arguments before calling them, and do not commit a real API key or place it in a prompt or tool argument.

## Composio Custom MCP

Composio requires a public HTTPS MCP endpoint. Configure the endpoint as `https://mcp.lunidex.app/mcp`; serve that final URL directly without a redirect, and never put an API key in the URL. The HTTP service requires a per-user Bearer key on every request and accepts server-to-server requests without an `Origin` header. See [Composio's Custom MCP guide](https://docs.composio.dev/docs/extending-sessions/custom-mcp) for the toolkit setup flow.

Create a Custom MCP toolkit with the following authentication scheme. Composio's generic API key field is inserted into the Authorization header for each connected user:

```json
{
  "auth_schemes": [
    {
      "mode": "API_KEY",
      "headers": {
        "Authorization": "Bearer {{generic_api_key}}"
      }
    }
  ]
}
```

In Composio, choose **Private** when the toolkit is only for your own Lunidex account; per-user private toolkits require a Pro plan. Shared toolkits (`user_id: "all"`) are available on all plans. Each Composio user must connect their own Lunidex API key in either setup. Keep one toolkit per Lunidex user/account when separate ownership and administration are needed. Do not configure a shared server-side `LUNIDEX_API_KEY` for HTTP mode.

After the first account connection, Composio syncs the toolkit's tools. Reconnect or resync Composio after deploying changes to the MCP tool surface (such as adding new tools). Use `read_write` API keys only for users who should be able to call write tools; the Lunidex API still checks each key's permissions.

## HTTP mode and local reverse proxy

Stdio remains the default. Start the optional HTTP server explicitly with `npm start -- --http` or `MCP_TRANSPORT=http npm start`. It listens on `127.0.0.1:3001` by default. Set `MCP_HTTP_HOST=0.0.0.0` only when a container needs to accept traffic through its published port. `MCP_ALLOWED_ORIGINS` adds comma-separated exact Origins; `https://mcp.lunidex.app` is always allowed, and missing Origin is accepted for server-to-server callers such as Composio. Malformed and unlisted Origin values receive `403`.

Before processing each HTTP MCP request, the server verifies the supplied key with Lunidex's `GET /me` endpoint. This adds one API read request per HTTP exchange and uses the connected account's read quota.

The included multi-stage Dockerfile runs as the unprivileged `node` user and does not include a shared API key. `compose.yml` publishes the service only on host loopback, and [`Caddyfile.example`](Caddyfile.example) shows the matching host-level reverse proxy:

Build and start the local Compose service with:

```sh
docker compose build
docker compose up -d
```

```caddyfile
mcp.lunidex.app {
    reverse_proxy 127.0.0.1:3001
}
```

This gives Caddy a local upstream at `127.0.0.1:3001`; the MCP endpoint path remains `/mcp`.

HTTP POST bodies are limited to 2 MiB. HTTP tool calls also cap combined array elements and object members at 305,000, just above the largest input accepted by the existing transaction schemas. The stdio transport does not apply these HTTP-specific bounds. See [`docs/ovh-deployment.md`](docs/ovh-deployment.md) for a staged OVH/Caddy deployment and rollback procedure.

## Configuration

| Variable | Required | Description |
| --- | --- | --- |
| `LUNIDEX_API_KEY` | Stdio account tools | Lunidex API key in the MCP host environment. Blank or missing values produce a `MISSING_API_KEY` error before an account request is sent. HTTP mode reads each user's key from the request header instead. |
| `LUNIDEX_API_BASE_URL` | No | API base URL; defaults to `https://lunidex.app/api/v1`. Must use HTTPS, except HTTP is allowed for `localhost` and loopback mock servers. Do not include credentials, a query, or a fragment. |
| `MCP_TRANSPORT` | No | Set to `http` to use HTTP mode; stdio remains the default. `--http` is an equivalent explicit switch. |
| `MCP_HTTP_HOST` | HTTP only | Listener address; defaults to `127.0.0.1`. Containers can bind `0.0.0.0` while publishing the host port on loopback. |
| `MCP_HTTP_PORT` | HTTP only | Listener port; defaults to `3001`. |
| `MCP_ALLOWED_ORIGINS` | No | Comma-separated exact Origin allowlist additions. `https://mcp.lunidex.app` is always allowed. Missing Origin is allowed for server-to-server clients. |

The server does not load `.env` files automatically. [`.env.example`](.env.example) documents the variables; configure them in the MCP host's server environment. HTTP mode does not need a shared Lunidex API key in the service environment.

## Tools

Successful calls return the Lunidex JSON response envelope as text. Structured upstream errors preserve their `code` and `message`; error details are omitted, and API keys in messages are redacted.

### Read tools

| Tool | API route | Inputs |
| --- | --- | --- |
| `get_me` | `GET /me` | None |
| `get_summary` | `GET /summary` | None |
| `list_cards` | `GET /cards` | Optional `cursor`, `limit` (1–100), `language`, `set` |
| `get_card` | `GET /cards/{cardId}` | `cardId`; optional `language` |
| `search_sealed_catalogue` | `GET /sealed/catalogue` | Optional `q` (up to 150 Unicode code points), `cursor` |
| `list_sealed_positions` | `GET /sealed/positions` | Optional `cursor`, `limit` (1–100), `language` (`unknown`, `en`, `fr`, `es`, `de`, `it`, `ja`), `productId` |
| `get_sealed_position` | `GET /sealed/positions/{productId}` | Positive integer `productId` |
| `list_sealed_transactions` | `GET /sealed/transactions` | Optional `cursor`, `limit` (1–100), `language`, `productId`, `type` (`buy`, `sell`, `exchange`), `includeVoided`, `voided` |
| `get_sealed_transaction` | `GET /sealed/transactions/{id}` | Transaction UUID `id` |
| `list_binders` | `GET /binders` | Optional `q` (max 120 chars), `cursor`, `limit` (1–100) |
| `get_binder` | `GET /binders/{binderId}` | Binder UUID `binderId`; optional `cursor`, `limit` (1–100), `language`, `q` (max 120 chars) |
| `get_binder_layout` | `GET /binders/{binderId}/layout` | Binder UUID `binderId`; optional `page` (≥ 1), `includeMetadata` (boolean) |

Opaque cursors are passed through unchanged; pagination behavior follows the Lunidex API.

### Write tools

| Tool | API route | Inputs |
| --- | --- | --- |
| `set_card_quantity` | `PUT /cards/{cardId}` | `cardId`, `language`, `variant` (`unspecified`, `normal`, `reverse`, `holo`), absolute `quantity` (0–10,000) |
| `create_sealed_transaction` | `POST /sealed/transactions` | Transaction draft, current account `expectedRevision`, and `idempotencyKey` (8–200 characters) |
| `update_sealed_transaction` | `PATCH /sealed/transactions/{id}` | Transaction UUID `id`, current transaction `revision`, current account `expectedRevision`, and replacement transaction draft |
| `void_sealed_transaction` | `POST /sealed/transactions/{id}/void` | Transaction UUID `id`, current transaction `revision`, and current account `expectedRevision` |
| `create_binder` | `POST /binders` | `name` (1–120 trimmed chars); optional `description` (max 2000 chars) |
| `rename_binder` | `PATCH /binders/{binderId}` | Binder UUID `binderId`, and at least one of `name` (1–120 trimmed chars) or `description` (max 2000 chars) |
| `add_cards_to_binder` | `POST /binders/{binderId}/cards` | Binder UUID `binderId`, `cards` (1–100 items with `cardId`, `language`, optional `variant` and `quantity` 0–9999); optional `onDuplicate` (`increment`, `set`, `skip`), `syncCollection` |
| `set_binder_card_quantity` | `PUT /binders/{binderId}/cards/{cardId}` | Binder UUID `binderId`, `cardId`, `language`, `quantity` (0–9999); optional `variant`, `syncCollection` |
| `move_binder_cards` | `POST /binders/{sourceBinderId}/cards/move` | Distinct UUIDs `sourceBinderId` and `targetBinderId`, `cards` (1–100 items with `cardId`, `language`, optional `quantity` 1–9999) |
| `remove_cards_from_binder` | `POST /binders/{binderId}/cards/remove` | Binder UUID `binderId`, `cards` (1–100 items with `cardId`, `language`) |
| `move_binder_card` | `POST /binders/{binderId}/layout/move` | Binder UUID `binderId`, `cardId`, `language`, `targetPage` (≥ 1), `targetSlot` (1–16); optional `copyIndex` (0–9998), `mode` (`insert`, `swap`), `expectedSnapshot` |
| `set_binder_layout` | `PUT /binders/{binderId}/layout` | Binder UUID `binderId`, at least one of `gridPreset` (`2x2`, `3x3`, `4x3`, `4x4`) or `cardOrder` (up to 10,000 items with `cardId`, `language`, optional `copyIndex`, `copyCount`); optional `expectedSnapshot` |

Transaction drafts include `kind` (`buy`, `sell`, `exchange`), `cardmarketProductId`, `language`, `date`, and `quantity`. Optional fields include unit price, fees, shipping, discounts, payment fees, other costs, exchange details, and allocation method (`fifo` or `manual`). Amounts are in cents. The server validates tool inputs; Lunidex applies its own permission checks, business rules, and rate limits.

For new exchanges, use `exchangeGives` to record every outgoing product in the same transaction. Each leg carries its own product ID, language, quantity, and optional manual lot selections. The older `exchangeGive` object remains accepted for single-product exchanges, including transaction-level `selections` for legacy manual allocation. Do not mix transaction-level selections with `exchangeGives`.

```json
{
  "expectedRevision": 12,
  "idempotencyKey": "trade-2026-12-04-001",
  "kind": "exchange",
  "cardmarketProductId": 102,
  "language": "fr",
  "date": "2026-12-04",
  "quantity": 1,
  "exchangeGives": [
    { "cardmarketProductId": 201, "language": "fr", "quantity": 1 },
    { "cardmarketProductId": 202, "language": "fr", "quantity": 2 },
    { "cardmarketProductId": 203, "language": "fr", "quantity": 1 }
  ],
  "allocationMethod": "fifo"
}
```

In manual mode, add `selections: [{ "lotId": "…", "quantity": 1 }]` to each `exchangeGives` entry. Reads return all outgoing legs with their allocated lot IDs and costs. One idempotency key and expected revision cover the complete exchange.

`set_card_quantity` sets an absolute quantity; `0` removes that holding. Reuse the same idempotency key when retrying the same transaction creation. Update and void calls use revisions so the API can reject stale changes. The server does not expose a delete operation, and it does not automatically retry writes.

## OpenAPI resource

The `lunidex://api/openapi` resource returns the public OpenAPI 3.1 document from `GET /openapi.json`. It does not require an API key and does not send one with the request. It uses `LUNIDEX_API_BASE_URL` when configured.

## Development

```sh
npm start         # Run stdio mode directly
npm start -- --http # Run HTTP mode on 127.0.0.1:3001
npm test          # Run tests, including stdio and Streamable HTTP tests with local mocks
npm run typecheck
npm run lint
npm run build
```

The tests use local mocks and do not call the production Lunidex API or require a real account key.
