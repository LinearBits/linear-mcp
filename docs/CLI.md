# CLI reference

`linearbits-mcp` connects local programs to the LinearBits MCP server, configures clients and checks the connection. It needs Node.js 20 or later.

Run it as `npx -y @linearbits/mcp <command>`, or as `node bin/linearbits-mcp.js <command>` from a clone. The examples below use the short name `linearbits-mcp`.

The exit code is 0 on success. It is 1 when an option, argument or command is wrong, a sign-in fails, a `doctor` check fails, or `install` or `uninstall` has to skip a file.

## Options for every command

| Option             | Purpose                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `--url <endpoint>` | Endpoint to use instead of `LINEARBITS_MCP_URL` or `https://linearbits.com/api/mcp`. It must start with `https://` or `http://` |
| `-v`, `--version`  | Print the version and exit                                                                                                      |
| `-h`, `--help`     | Print usage and exit                                                                                                            |

Write options with a value as `--url <endpoint>` or `--url=<endpoint>`. The [environment variables](../README.md#environment-variables) set defaults. An option wins over its variable.

## Commands

### `serve`

Runs the bridge. This is the default when you give no command, so it is what a client starts. It reads JSON-RPC messages from standard input, one per line, and writes answers to standard output. Everything else goes to standard error.

| Option                | Purpose                                              |
| --------------------- | ---------------------------------------------------- |
| `--token <pat>`       | Use a Personal Access Token and never open a browser |
| `--config-dir <path>` | Folder that holds `tokens.json`                      |

### `install [client...]`

Adds a `linearbits` entry to client configuration files. Without names, it configures every client whose configuration file or folder exists.

| Option           | Purpose                                                                                                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `--all`          | Configure all supported clients, creating files that do not exist                                                              |
| `--client <a,b>` | Another way to name clients, separated by commas                                                                               |
| `--local`        | Point `claude-desktop` and `zed` bridge entries at this local Node binary and CLI checkout instead of `npx -y @linearbits/mcp` |
| `--dry-run`      | List the files that would change and write nothing                                                                             |
| `--token <pat>`  | Store the token in each entry, in plain text                                                                                   |

```bash
linearbits-mcp install cursor vscode --dry-run
```

The command keeps other settings, but it rewrites JSON files with two-space indentation. If a `linearbits` entry already exists, your own choices in it, such as always-allowed tools, are kept in JSON files. It replaces a file only after the new content is fully written. A file it cannot parse is skipped with a message, the other clients are still configured, and the exit code is 1.

`LINEARBITS_MCP_TOKEN` has the same effect as `--token` here. Unset it if you do not want the token copied into configuration files. For Codex, the entry names the variable instead of storing its value, so export the variable before you start Codex.

The entries for `claude-desktop` and `zed` run the published package with `npx -y @linearbits/mcp` by default. To use a local checkout, pass `--local` from a clone (which writes your current `node` path and `bin/linearbits-mcp.js`) or follow the manual steps for [Claude Desktop](../README.md#claude-desktop) and [Zed](../README.md#zed).

### `uninstall [client...]`

Removes only the `linearbits` entry from client configuration files, preserving other servers and settings.

| Option           | Purpose                                            |
| ---------------- | -------------------------------------------------- |
| `--all`          | Check every supported client configuration path    |
| `--client <a,b>` | Another way to name clients, separated by commas   |
| `--dry-run`      | List the files that would change and write nothing |

### `login`

Opens the LinearBits approval page and stores the tokens it receives. The page address is also printed, in case no browser opens. You have five minutes to approve.

| Option                | Purpose                                                                                                                                   |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `--scopes "<scopes>"` | Permissions to request, separated by spaces (or `"all"` / `"read-write"`). Default: `profile:read learn:read workspace:read jobs:read erp:read` |
| `--all-scopes`        | Request all read and write permissions across Profile, Learn, Workspace, Jobs, and ERP                                                    |
| `--config-dir <path>` | Folder that holds `tokens.json`                                                                                                           |

A write scope also brings its read scope. The approval page does not tick write permissions for you, so tick the ones you want. The [permission table](../README.md#permissions--tool-catalog) lists what each scope allows.

### `logout`

Attempts to revoke the stored OAuth grant on the server (RFC 7009) and deletes the local record for that endpoint. If the server is unreachable, the local copy is still deleted and a message reminds you to revoke under [Profile → Integrations](https://linearbits.com/profile#integrations).

A token from `LINEARBITS_MCP_TOKEN` is not affected; the command reminds you when one is set.

Options: `--local-only` (skip server revocation), `--config-dir <path>`.

### `status`

Prints the endpoint, whether a token is set by option or environment, the scopes of the stored sign-in, and its expiry. It makes no network requests and never prints a token.

Options: `--json`, `--token <pat>`, `--config-dir <path>`. The JSON form adds `expiresAt`, the expiry of the current access token. The bridge refreshes that token on its own.

### `doctor`

Checks the server's public metadata and, when you are signed in, makes two live calls. The exit code is 1 when a check fails.

Options: `--json`, `--token <pat>`, `--config-dir <path>`. The JSON form adds the address, the HTTP status and the CORS header of each metadata request. The CORS header is information, not a check.

### `deeplinks`

Prints setup and one-click install links for ChatGPT Plugins, Claude.ai, Claude Desktop (`.mcpb`), Cursor, VS Code and VS Code Insiders. With `--url`, the links point at that endpoint.

## Doctor checks

| Check                           | Passes when                                                                                        | If it fails                                                                                          |
| ------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| OAuth Protected Resource        | The endpoint's resource metadata loads as JSON and agrees with the authorization server's `issuer` | Check the URL and your network. A proxy may be blocking `/.well-known/` or rewriting issuer metadata |
| OAuth Authorization Server      | The authorization server metadata loads                                                            | As above                                                                                             |
| OpenID Discovery Alias          | Metadata also loads at the OpenID address                                                          | As above                                                                                             |
| MCP Server Card                 | The card loads and names no tool, resource or prompt twice                                         | Report it if the message reports duplicate entries                                                   |
| Unauthenticated OAuth Challenge | A request without a token gets HTTP 401 and a pointer to the metadata                              | The URL is not a LinearBits MCP endpoint, or a proxy removes the `WWW-Authenticate` header           |
| CORS Preflight                  | `OPTIONS` preflight allows `https://chatgpt.com` and `https://claude.ai` (or `*`) and `Authorization` | Check proxy or server CORS headers on `/api/mcp`                                                  |
| ChatGPT & LLM Plugin Readiness  | OAuth advertises PKCE S256 + DCR/CIMD, `search`/`fetch` are read-only, and tools declare `readOnlyHint` | Verify OAuth metadata and MCP tool annotations on the server                                    |
| Local Credentials               | Shown as `○` when you are not signed in, and as `✗` when refreshing the stored sign-in fails       | Run `login`. For `temporarily unavailable`, wait and try again                                       |
| Authenticated initialize        | The server accepts your token and names itself                                                     | HTTP 401 means the token is wrong, expired or revoked                                                |
| Authenticated tools/list        | At least one tool is returned across all pages, none twice                                         | Approve at least one scope for a product your account can use                                        |
| Authenticated resources/list    | Server advertises `resources` capability and returns a valid resource list                         | Check resource handlers and granted scopes                                                           |
| Authenticated prompts/list      | Server advertises `prompts` capability and returns a valid prompt list                             | Check prompt handlers and granted scopes                                                             |
| Authenticated MCP Handshake     | Appears only when the live calls could not be made                                                 | Read the message. It is usually a timeout or a network error                                         |

## Client configuration files

`install` writes to these files. `<config>` is `$XDG_CONFIG_HOME`, or `~/.config` when that is not set.

| Client            | macOS                                                                      | Windows                                                | Linux                                                 |
| ----------------- | -------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------- |
| `claude-desktop`  | `~/Library/Application Support/Claude/claude_desktop_config.json`          | `%APPDATA%\Claude\claude_desktop_config.json`          | `<config>/Claude/claude_desktop_config.json`          |
| `vscode`          | `~/Library/Application Support/Code/User/mcp.json`                         | `%APPDATA%\Code\User\mcp.json`                         | `<config>/Code/User/mcp.json`                         |
| `vscode-insiders` | `~/Library/Application Support/Code - Insiders/User/mcp.json`              | `%APPDATA%\Code - Insiders\User\mcp.json`              | `<config>/Code - Insiders/User/mcp.json`              |
| `zed`             | `<config>/zed/settings.json`                                               | `%APPDATA%\Zed\settings.json`                          | `<config>/zed/settings.json`                          |

These use the same path under your home folder on every system:

| Client        | File                                    | Key                        |
| ------------- | --------------------------------------- | -------------------------- |
| `claude-code` | `~/.claude.json`                        | `mcpServers`               |
| `cursor`      | `~/.cursor/mcp.json`                    | `mcpServers`               |
| `windsurf`    | `~/.codeium/windsurf/mcp_config.json`   | `mcpServers`               |
| `codex`       | `~/.codex/config.toml`                  | `[mcp_servers.linearbits]` |
| `gemini-cli`  | `~/.gemini/settings.json`               | `mcpServers`               |
| `antigravity` | `~/.gemini/antigravity/mcp_config.json` | `mcpServers`               |

`CLAUDE_CONFIG_DIR` replaces the home folder for `claude-code`, and `CODEX_HOME` replaces `~/.codex`, when they are set.

Claude Desktop uses the key `mcpServers`, VS Code uses `servers`, and Zed uses `context_servers`.

Cline and Roo Code keep their settings in VS Code's `User` folder, next to the `mcp.json` above:

| Client     | Path inside `Code/User`                                                 |
| ---------- | ----------------------------------------------------------------------- |
| `cline`    | `globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json` |
| `roo-code` | `globalStorage/rooveterinaryinc.roo-cline/settings/mcp_settings.json`   |
