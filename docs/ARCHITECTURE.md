# Architecture

This repository connects AI assistants to the LinearBits MCP server. It contains no server code. The server runs in the LinearBits platform at `https://linearbits.com/api/mcp`.

This guide describes the code on `main`. The released 1.0.0 `.mcpb` file is older. For example, its bridge has no timeout.

## The parts

| Part             | Source                  | Responsibility                                                     |
| ---------------- | ----------------------- | ------------------------------------------------------------------ |
| CLI              | `bin/linearbits-mcp.js` | Parses arguments and runs one command                              |
| Bridge           | `src/bridge.js`         | Manages stdio framing, auth retry, and message relaying            |
| Streamable HTTP  | `src/streamableHttp.js` | Builds protocol headers, dispatches HTTP/SSE, parses SSE events    |
| Sign-in          | `src/auth.js`           | OAuth discovery, registration, login, refresh, and revocation      |
| Token storage    | `src/tokenStore.js`     | Config dir resolution and `tokens.json` CRUD                       |
| OAuth callback   | `src/oauthCallback.js`  | PKCE pair generation, browser opener, and loopback callback server |
| HTTP timeouts    | `src/httpTimeout.js`    | Abortable fetch timeout and signal racing helpers                  |
| Installer        | `src/clients.js`        | Knows each client's configuration file and entry format            |
| Diagnostics      | `src/doctor.js`         | Runs the `doctor` checks                                           |
| File writes      | `src/atomicFile.js`     | Replaces a file only after the new content is written              |
| Constants        | `src/constants.js`      | Version, default endpoint, default scopes and install links        |

The code is plain JavaScript in ES modules, with no build step and no dependencies. A client can therefore start it from a clone or from the `.mcpb` file without an install.

## Two ways to connect

Clients with HTTP support send requests to the endpoint themselves and run their own OAuth sign-in. This repository only gives them an address, through a manifest, a link or a configuration entry.

Other clients start a local program and talk to it over standard input and output, known as the stdio transport. For them, the bridge translates.

```mermaid
sequenceDiagram
    participant C as Client
    participant B as linearbits-mcp
    participant S as linearbits.com/api/mcp
    C->>B: one JSON-RPC message on stdin
    B->>B: find a valid token
    B->>S: POST with the token
    alt token expired
        S-->>B: HTTP 401
        B->>S: refresh, then repeat the POST once
    end
    S-->>B: JSON or an event stream
    B-->>C: one line per message on stdout
```

## The bridge

- **Framing.** Each input line is one HTTP request. Each JSON message in the answer becomes one output line, whether it arrives as a JSON body or as server-sent events.
- **Concurrency.** Lines are handled as they arrive. A slow tool call does not hold up the next message, so answers can come back in a different order. Clients match them by `id`.
- **Protocol version.** The bridge remembers the version from the `initialize` answer and sends it in the `MCP-Protocol-Version` header. For version `2026-07-28`, it also sends `Mcp-Method` and `Mcp-Name` (including `completion/complete` targets, using `=?base64?...?=` encoding for non-ASCII values).
- **Timeouts.** The limit is 30 seconds without any data. It starts over with each part of a stream. `LINEARBITS_MCP_TIMEOUT_MS` changes it.
- **Errors.** Every request gets an answer. A line that is not valid JSON returns code `-32700`, JSON that is not a message returns `-32600`, and network, HTTP and sign-in failures return `-32000` with a message. A JSON-RPC error the server sends with a failed status keeps its own code and data. Logs go to standard error so they never mix with protocol messages.

## Sign-in

The bridge looks for a token in this order:

1. `--token`, then `LINEARBITS_MCP_TOKEN`.
2. The stored access token for this endpoint, if it has not expired.
3. A new access token, using the stored refresh token.
4. A browser sign-in.

A Personal Access Token from step 1 is used as given. The bridge does not refresh it, and a 401 answer goes straight to the client.

```mermaid
sequenceDiagram
    participant B as linearbits-mcp
    participant A as LinearBits OAuth server
    participant U as Your browser
    B->>A: read the discovery metadata
    B->>A: register as a client, if none was used in the last 25 days
    B->>B: listen on a random port of 127.0.0.1
    B->>U: open the approval page with a PKCE challenge
    U->>A: sign in and approve scopes
    A-->>U: redirect to the local port with a code
    U-->>B: code and state
    B->>A: exchange the code and the PKCE verifier
    A-->>B: access token and refresh token
```

PKCE ties the code to the program that asked for it: the exchange fails without the verifier, which never leaves the bridge until that step. The `state` value rejects callbacks that belong to another attempt. The local listener accepts connections from this computer only and closes after the sign-in.

Refresh tokens rotate, which means each one works once. When several requests meet an expired token together, the bridge runs one refresh and shares the result. If another bridge process refreshed first, it picks up the token that process stored.

## Token storage

`tokens.json` holds one record per endpoint, so a self-hosted server and linearbits.com can be used side by side. The file is created with mode `0600` and its folder with `0700`. The [README](../README.md#where-files-are-stored) gives the location. Tokens are not encrypted; anyone who can read your files as you can use them.

## The installer

Each supported client has a definition with its file, format, root key and entry shape. The differences are small but matter: Gemini CLI expects `httpUrl`, Windsurf and Antigravity expect `serverUrl`, VS Code keeps its list under `servers`, and Codex uses TOML. The installer parses the file, replaces only the `linearbits` entry and writes the result in one step. The [CLI reference](CLI.md#client-configuration-files) lists the files.

## Manifests

One version number and one endpoint appear in many files, because each ecosystem reads its own format.

| Ecosystem             | Files                                                                           |
| --------------------- | ------------------------------------------------------------------------------- |
| npm                   | `package.json`                                                                  |
| Official MCP Registry | `server.json`                                                                   |
| Claude Code           | `.claude-plugin/`, `.mcp.json`, `skills/linearbits/SKILL.md`                    |
| Claude Desktop        | `mcpb/manifest.json`, packed with `bin/` and `src/` into `dist/linearbits.mcpb` |
| Gemini CLI            | `gemini-extension.json`, `GEMINI.md`                                            |
| Antigravity           | `plugins/antigravity/`                                                          |
| Smithery, Glama       | `smithery.yaml`, `glama.json`                                                   |

`npm run validate` fails when a version, name or endpoint disagrees.

## Where tools are defined

The tool names in the [README](../README.md#permissions--tool-catalog) and [`GEMINI.md`](../GEMINI.md) describe the server. The server's code is the source of truth:

- Scopes: [`backend/internal/domains/enterprise/mcp`](https://github.com/LinearBits/linear-bits/tree/main/backend/internal/domains/enterprise/mcp) in linear-bits
- Learning, workspace, ERP and search tools: the `mcp*.go` files in [`backend/internal/app`](https://github.com/LinearBits/linear-bits/tree/main/backend/internal/app)
- Jobs tools: the `mcp_*.go` files in [`backend/jobs`](https://github.com/LinearBits/linear-job/tree/main/backend/jobs) in linear-job

The [server card](https://linearbits.com/.well-known/mcp/server-card.json) shows what the live server offers.

## Verification

| Command                             | Proves                                                                      |
| ----------------------------------- | --------------------------------------------------------------------------- |
| `npm run arch`                      | Enforces the downward module DAG, no `export *`, Markdown links, and file-size ratchet |
| `npm run validate`                  | Manifests agree on version, name and endpoint                                          |
| `npm test`                          | Sign-in, refresh, relaying, installer output and manifests behave as tested            |
| `npm run build:mcpb`                | The Claude Desktop extension can be packed. It needs the `zip` command                 |
| `npm run check`                     | All four. CI runs this on every pull request                                           |
| `node bin/linearbits-mcp.js doctor` | The live server answers as expected                                                    |
