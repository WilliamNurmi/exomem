# Link daemon

The link daemon connects this machine's Exomem to exomem.io, so ChatGPT, claude.ai, Claude on phones and other hosts can query it through `https://mcp.exomem.io/mcp`. It opens one outbound WebSocket to the relay, so no inbound port, router setting or public IP is needed.

```bash
pnpm link:pair                       # once: approve this device on exomem.io
pnpm link:install-service --load     # keep it running in the background (launchd or systemd)
pnpm link:status                     # pairing, service, connection and exposure at a glance
```

`pnpm link:start` runs the daemon in the foreground instead. The command is not `pnpm link` because that name is a pnpm built-in.

## What happens

1. `link:pair` asks exomem.io for a pairing code and prints an approval link. After you sign in and approve, the daemon receives a device token and stores it in `local/link.json` (mode 0600, gitignored).
2. `link:start` serves the HTTP MCP endpoint on `127.0.0.1:7411`, or reuses a `pnpm mcp:http` already running there, and connects to `wss://mcp.exomem.io/link` with the device token.
3. For every relayed request the daemon replays the MCP POST against the local endpoint. It adds the local bearer token and `X-Exomem-Channel: relay`, so the remote exposure policy applies (`pnpm exposure:set <source> --local-only`). Only `accept`, `content-type` and `mcp-*` headers cross the link in either direction.
4. Answers go back verbatim. When the local server is down or slower than 60 seconds, the relay gets a failure code instead and shows the host a plain explanation.

At start the daemon logs which sources and collections are local-only, or warns when `EXOMEM_MCP_POLICY_CHANNELS` leaves `relay` out and the policy therefore does not apply. Its log has one line per request with id, status and duration; request and response bodies are never logged.

## Protocol

`src/link/protocol.ts` defines the frames and limits (protocol version 1). `exomem-cloud` carries a verbatim copy, and both repositories pin its SHA-256 in a test.

| Direction | Frame | Purpose |
| --- | --- | --- |
| device → relay | `hello` | Protocol and tool contract versions, server version, device name, demo flag, concurrency |
| relay → device | `welcome` / `refuse` | Accepts the device, or refuses with `update_required`, `unauthorized`, `revoked` or `replaced` |
| relay → device | `request` | One MCP POST: allowed headers and body |
| device → relay | `response` / `failure` | Status, headers and body verbatim, or a failure code |
| both | `ping` / `pong` | Every 20 seconds; a side silent for 60 seconds is dropped |

Limits: request bodies 256 KiB, response bodies 4 MiB (binary resource reads are base64 inside the JSON answer, so the local server refuses asset originals above 3,000,000 bytes and offers the thumbnail variant), four requests forwarded at a time with up to 64 waiting. The daemon reconnects with exponential backoff from 1 to 60 seconds. After a refusal it stops and exits with status 0, and the service does not restart it; `link:status` shows the refusal and what to do.

## Background service

`link:install-service` writes `~/Library/LaunchAgents/io.exomem.link.plist` on macOS or `~/.config/systemd/user/exomem-link.service` on Linux. Without `--load` it prints the load command instead of running it. `--print` shows the file, and `--uninstall` unloads and removes it. Logs go to `local/logs/`.

The service file records the absolute path of the Node binary that ran the command, so re-run `link:install-service --load` after switching Node versions (for example with nvm). The service restarts the daemon only after a crash. A second instance, such as the demo workspace with `EXOMEM_ENV_FILE=.env.demo`, gets its own service name (`io.exomem.link.demo`) and its own state file.

exomem.io can only reach the machine while it is awake and online. A Mac that serves Exomem should not sleep on AC power, for example with `sudo pmset -c sleep 0`. A laptop that sleeps simply shows as offline, and hosts get a "device offline" message until it wakes.

## Configuration

Registry target `link` (see `docs/configuration.md`): `EXOMEM_LINK_PAIRING_URL` (`https://exomem.io`), `EXOMEM_LINK_STATE_PATH` (`local/link.json`), `EXOMEM_LINK_DEVICE_NAME` (hostname), `EXOMEM_LINK_CONCURRENCY` (4), `EXOMEM_LINK_REQUEST_TIMEOUT_MS` (60000). The daemon connects to the relay URL returned by pairing. Plain `ws://` and `http://` are accepted only for loopback hosts, for local development against a relay on this machine.

`pnpm link:unlink` revokes the device on exomem.io when reachable and deletes the local token.
