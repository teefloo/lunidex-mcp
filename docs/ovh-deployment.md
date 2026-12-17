# OVH deployment preparation

This runbook prepares a later deployment of the MCP service at
`https://mcp.lunidex.app/mcp`. Do not start it until the change has been reviewed
and explicitly approved. The Lunidex website and its existing services must stay
untouched.

## Before the maintenance window

1. Confirm which OVH VPS and Docker host should run the service, the VPS public
   IPv4 address, and the existing Caddy configuration and reload procedure. The
   repository does not assume the VPS path, login, firewall policy, or Caddy
   installation layout.
2. Record the current Lunidex MCP commit and the current Caddy configuration
   revision. Make a timestamped backup of the Caddy configuration file before
   editing it. Do not replace the complete Caddy configuration.
3. Confirm ports 80 and 443 reach the existing Caddy process and that host port
   3001 is unused. The Compose service binds only to `127.0.0.1:3001`.
4. Confirm a Lunidex API key for a dedicated test account is available in the
   operator's secret manager. Never place a real key in an environment file,
   Compose file, shell history, URL, command output, or deployment log. The HTTP
   container does not require a shared `LUNIDEX_API_KEY`.
5. If the reviewed MCP release adds or changes API routes, verify those routes
   on the matching approved Lunidex API release before installing the MCP.

## DNS and TLS preflight

In Cloudflare, add or verify a record for `mcp.lunidex.app` that points to the
OVH VPS public address. Preserve unrelated zone records. Choose the Cloudflare
proxy mode according to the existing TLS policy and confirm that it supports
long-lived SSE responses used by Streamable HTTP. Caddy must be able to serve
the hostname on ports 80/443 and obtain or use a valid certificate.

After the DNS change, check from outside the VPS:

```sh
dig +short A mcp.lunidex.app
dig +short AAAA mcp.lunidex.app
curl -sS -o /dev/null -w '%{http_code} %{url_effective}\n' https://mcp.lunidex.app/mcp
```

Check that HTTPS has a valid hostname certificate and that `/mcp` is not
redirected to another URL. Before the service is installed, an HTTP error is
expected; after installation, an unauthenticated POST should return `401` with
`WWW-Authenticate: Bearer`.

## Install after approval

1. Check out the reviewed commit on the VPS and build the dedicated Compose
   service:

   ```sh
   git checkout <reviewed-commit>
   docker compose -p lunidex-mcp build
   docker compose -p lunidex-mcp up -d
   ```

2. Add only this site block to the existing Caddy configuration, retaining all
   existing site blocks and global options:

   ```caddyfile
   mcp.lunidex.app {
       reverse_proxy 127.0.0.1:3001
   }
   ```

   Validate the complete Caddy configuration using the host's supported Caddy
   command, then reload Caddy using its established service manager.
3. Confirm that the web Lunidex site and other existing routes remain healthy.
   Then check the new endpoint:

   ```sh
   curl -i -X POST https://mcp.lunidex.app/mcp
   ```

   It should return `401`, not redirect. Use the MCP Inspector or a Composio
   Custom MCP connection with a dedicated test user's Lunidex key to verify
   `tools/list` matches the tool inventory in the README at the reviewed commit.
   Verify account isolation with two distinct test accounts and their own keys;
   each `get_me` result must identify the matching account. Check read-only
   credentials can read and that Lunidex rejects writes. With an approved
   write-enabled test account only, exercise one card, binder, deck, and sealed
   transaction (including metadata read-back and correction) with disposable
   data. Use a separate idempotency key for each new sealed transaction.
4. In Composio, configure the endpoint as
   `https://mcp.lunidex.app/mcp` and send each user's key in
   `Authorization: Bearer {{generic_api_key}}`. Never put keys in the endpoint
   URL or in a shared server environment variable. Resync or reconnect the
   Composio toolkit after the MCP passes verification, then verify the new
   tools appear in the connected toolkit.

## Rollback

1. Keep the existing Lunidex Caddy blocks in service. Remove only the new
   `mcp.lunidex.app` site block from the current Caddy configuration, validate
   the full configuration, and reload Caddy. If validation fails, restore the
   timestamped backup and validate before reloading.
2. Stop and remove only the dedicated MCP Compose project:

   ```sh
   docker compose -p lunidex-mcp down
   ```

3. If reverting to an earlier MCP release, check out the recorded previous
   commit and rebuild/restart only that Compose project. Do not run broad Docker
   prune commands; leave Lunidex website containers, networks, volumes, and
   images intact.
4. Confirm the Lunidex website and existing Caddy routes remain available.
   Keep the DNS record until the reason for rollback is understood; remove or
   change only `mcp.lunidex.app` if it is necessary to stop routing.
