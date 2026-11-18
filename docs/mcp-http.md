# Exomem over HTTP (`pnpm mcp:http`)

`pnpm mcp:http` serves the same tools as `pnpm mcp:stdio` over stateless Streamable HTTP. It is what the exomem.io link daemon forwards relay requests to, and it lets HTTP-capable hosts on this machine use Exomem directly without exomem.io.

## Start it

```bash
pnpm mcp:token          # once: writes a random EXOMEM_MCP_TOKEN into .env (pnpm project:setup does this too)
pnpm mcp:http           # http://127.0.0.1:7411/mcp
curl -s http://127.0.0.1:7411/healthz
```

| Endpoint | Behaviour |
| --- | --- |
| `POST /mcp` | MCP JSON-RPC, stateless (no session id), bearer token required |
| `GET /mcp`, `DELETE /mcp` | 405, `Allow: POST` |
| `GET /healthz` | `{ status, service, serverVersion, toolContractVersion, demo }`, no token needed |

Settings live in `.env` (see `docs/configuration.md`, target *MCP HTTP server*): `EXOMEM_MCP_HTTP_HOST` (default `127.0.0.1`), `EXOMEM_MCP_HTTP_PORT` (default `7411`), `EXOMEM_MCP_TOKEN`, `EXOMEM_MCP_POLICY_CHANNELS` (default `relay`), `EXOMEM_MCP_DEMO_MODE`, `EXOMEM_REMOTE_EXPOSURE_PATH`. Rotate the token with `pnpm mcp:token --rotate` and update every client that uses it.

The server binds to loopback by default and then rejects requests whose `Host` header is not `localhost`, `127.0.0.1` or `[::1]`. Binding to another interface exposes it to your network; the bearer token is then the only protection and traffic is plain HTTP, so prefer stdio or the exomem.io link for anything beyond this machine.

## Direct installs on this machine

Read the token from `.env` (`grep EXOMEM_MCP_TOKEN .env`) or print it with `pnpm mcp:token --print`.

**Claude Code**

```bash
claude mcp add --transport http exomem http://127.0.0.1:7411/mcp \
  --header "Authorization: Bearer <EXOMEM_MCP_TOKEN>"
```

or, without HTTP, `claude mcp add exomem -- pnpm --dir <repo> mcp:stdio`.

**Codex**

```bash
export EXOMEM_MCP_TOKEN=<token>   # in the shell profile Codex starts from
codex mcp add exomem --url http://127.0.0.1:7411/mcp --bearer-token-env-var EXOMEM_MCP_TOKEN
```

which writes to `~/.codex/config.toml`:

```toml
[mcp_servers.exomem]
url = "http://127.0.0.1:7411/mcp"
bearer_token_env_var = "EXOMEM_MCP_TOKEN"
```

**Claude Desktop**

Desktop custom connectors are reached from Anthropic's cloud, so they cannot use a loopback URL. Use stdio in `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "exomem": {
      "command": "pnpm",
      "args": ["--dir", "/path/to/exomem", "mcp:stdio"]
    }
  }
}
```

Away from this machine (ChatGPT, claude.ai, phones), connect through exomem.io instead: the link daemon (`pnpm link:start`, see `docs/link.md`) forwards those requests here with `X-Exomem-Channel: relay`.

## Channels and the remote exposure policy

Requests carrying `X-Exomem-Channel: relay` are relay requests; everything else is `direct`. The remote exposure policy (`pnpm exposure:set <sourceKey|collectionId> --local-only`, `pnpm exposure:show`) applies to the channels listed in `EXOMEM_MCP_POLICY_CHANNELS`, by default only `relay`, so direct installs keep seeing local-only data. Set `EXOMEM_MCP_POLICY_CHANNELS=direct,relay` to apply it everywhere. Details: `docs/agent-interface-spec.md`, *Remote exposure policy*.

## Logs

One stderr line per request: method, path, status, duration, channel, optional client label, and the JSON-RPC method plus tool name. Arguments and results are never logged.

`log_feedback` appends to `EXOMEM_FEEDBACK_LOG_PATH`, by default the gitignored `docs/dogfooding-log.md`, on direct connections. Through exomem.io the relay keeps the note itself and does not forward the call.

## Demo workspace

`EXOMEM_MCP_DEMO_MODE=true` marks the instance as the synthetic demo workspace. Set it up with `pnpm demo:init` and `EXOMEM_ENV_FILE=.env.demo pnpm demo:seed`; see `docs/demo-workspace.md`.

## Resources and size limits

Besides tools the server exposes two resource templates: `exomem://record/{recordId}` (markdown) and `exomem://asset/{assetId}?variant=original|thumbnail` (the bytes of an image or audio asset listed under `related.assets` by `get`, as a base64 blob). Originals above 3,000,000 bytes are refused with an error that names the thumbnail URI, so an answer always fits the 4 MiB the exomem.io link carries; thumbnails are JPEGs bounded to 512 px. `get` with `include.assets` also returns the thumbnails of the first four images as image content blocks. Hosts never see storage paths; the device resolves relative paths against the source's latest import input path (`docs/agent-interface-spec.md`, Resources).
