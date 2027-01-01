# LinearBits MCP Server (`com.linearbits/linearbits`)

Connect **Claude, ChatGPT, Cursor, VS Code, Codex, Gemini CLI, Antigravity, Windsurf, Zed, Cline and Roo Code** to your LinearBits learning progress, coding problems, study plans, workspace canvases, ERP workspaces and Jobs pipeline.

[One-click install](#one-click-install) · [Set up your client](#install-by-client) · [CLI](#cli-commands) · [Troubleshooting](#troubleshooting) · [Architecture](docs/ARCHITECTURE.md) · [Contributing](CONTRIBUTING.md)

[![CI](https://github.com/LinearBits/linear-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/LinearBits/linear-mcp/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-3ecf8e)](LICENSE) ![Node.js 20 or later](https://img.shields.io/badge/node-%E2%89%A5%2020-3ecf8e)

The Model Context Protocol (MCP) is a standard way for AI assistants to use outside tools. LinearBits runs an MCP server, so your assistant can read your progress, find a problem or check your job applications without copy and paste. You sign in with your LinearBits account and choose which permissions it gets.

This repository holds the connection guides, the plugin and extension manifests, and a command-line tool. The tool configures your clients and bridges the ones that can only start a local program. The server itself is part of the [LinearBits platform](https://github.com/LinearBits/linear-bits).

- **Remote Streamable HTTP endpoint:** `https://linearbits.com/api/mcp`
- **Authentication:** OAuth 2.1 with PKCE S256, or a scoped Personal Access Token (`lb_pat_...`)
- **Public install and reference page:** [linearbits.com/mcp](https://linearbits.com/mcp)
- **MCP server card:** [server-card.json](https://linearbits.com/.well-known/mcp/server-card.json), with every tool, input and prompt
- **Registry ID:** `com.linearbits/linearbits`

## What you can ask

| Ask your assistant                                         | It uses                                        | Permission        |
| ---------------------------------------------------------- | ---------------------------------------------- | ----------------- |
| "What should I study next?"                                | `get_learning_progress`, `get_course_evidence` | `learn:read`      |
| "Explain what this problem asks. Don't show the solution." | `search_learning`, `get_problem`               | `learn:read`      |
| "Which skills am I weakest at?"                            | `get_skill_mastery`                            | `learn:read`      |
| "Save a study plan with these five graph problems."        | `create_study_plan`                            | `learn:write`     |
| "Add this summary to my graphs canvas."                    | `list_canvases`, `append_canvas_note`          | `workspace:write` |
| "When am I free next week?"                                | `get_availability`                             | `workspace:read`  |
| "Which job applications need a follow-up?"                 | `get_pipeline_summary`                         | `jobs:read`       |
| "Find this customer's invoices in my shop."                | `list_erp_workspaces`, `search_erp`            | `erp:read`        |

The server also offers 23 ready-made prompts, which some clients show as slash commands. You see the ones your permissions and features allow.

- **Learn:** `continue_learning`, `debug_problem`, `build_study_plan`, `weekly_learning_recap`, `recall_quiz`, `explain_concept`, `compare_problems`, `mock_interview`, `lesson_flashcards`
- **Jobs:** `plan_job_search`, `find_roles`, `tailor_application`, `prepare_for_role`, `prepare_interview_stage`, `draft_follow_up`, `thank_you_note`, `weekly_pipeline_review`, `negotiation_notes`
- **ERP:** `daily_business_check`, `overdue_invoices`, `low_stock_reorder`, `month_end_checklist`, `customer_call_brief`

Most take a few options, such as a topic, a tone or a number of days, and suggest values for them. `prepare_for_role` needs both `jobs:read` and `learn:read`. See [all tools by permission](#permissions--tool-catalog).

## One-Click Install

- **Cursor:** [Install LinearBits in Cursor](https://cursor.com/en/install-mcp?name=linearbits&config=eyJ1cmwiOiJodHRwczovL2xpbmVhcmJpdHMuY29tL2FwaS9tY3AifQ%3D%3D)
- **VS Code:** [Install LinearBits in VS Code](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522linearbits%2522%252C%2522type%2522%253A%2522http%2522%252C%2522url%2522%253A%2522https%253A%252F%252Flinearbits.com%252Fapi%252Fmcp%2522%257D)
- **VS Code Insiders:** [Install in VS Code Insiders](https://insiders.vscode.dev/redirect?url=vscode-insiders%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522linearbits%2522%252C%2522type%2522%253A%2522http%2522%252C%2522url%2522%253A%2522https%253A%252F%252Flinearbits.com%252Fapi%252Fmcp%2522%257D)
- **Claude Desktop Extension (`.mcpb`):** [Download `linearbits.mcpb`](https://github.com/LinearBits/linear-mcp/releases/latest/download/linearbits.mcpb)
- **Claude.ai:** [Add LinearBits to Claude](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=LinearBits&connectorUrl=https%3A%2F%2Flinearbits.com%2Fapi%2Fmcp). The name and server URL are already filled in. Confirm, then select Connect. On Team and Enterprise plans, an Owner adds it for the organization first.
- **ChatGPT:** See the [ChatGPT steps](#chatgpt)

The first time your client connects, a LinearBits page opens in your browser. Sign in, pick the permissions and approve. Then ask "List my LinearBits study plans." to check the connection.

### Universal Auto-Installer CLI

The CLI writes the configuration for you. It requires Node.js 20 or later and is available on [npm](https://www.npmjs.com/package/@linearbits/mcp).

```bash
npx -y @linearbits/mcp install --dry-run   # list the files it would change
npx -y @linearbits/mcp install             # configure every detected client
```

For a local checkout, run `node bin/linearbits-mcp.js` in place of `npx -y @linearbits/mcp`.

Or name the clients you want (`claude-code`, `cursor`, `vscode`, `vscode-insiders`, `windsurf`, `codex`, `gemini-cli`, `antigravity`, `cline`, `roo-code`, `claude-desktop`, `zed`):

```bash
npx -y @linearbits/mcp install cursor vscode claude-code
```

The installer changes only the `linearbits` entry in each file. Restart the client afterward.

## Install by Client

### ChatGPT

1. On the web, open [ChatGPT Plugins](https://chatgpt.com/plugins), select **+**, then **Add custom MCP server**.
2. Enter `LinearBits` as the name and `https://linearbits.com/api/mcp` as the server URL.
3. Set authentication to **OAuth**, accept the risk warning and select **Create as a plugin**.
4. Install the plugin, sign in to LinearBits and choose what it can access. Read scopes are pre-selected; tick `learn:write`, `workspace:write`, `erp:write`, and/or `jobs:write` on the approval page if you want ChatGPT to create or update records across your system.
5. In a chat, type `@` and pick LinearBits.

In a managed workspace, an admin may need to allow custom MCP servers first. See [OpenAI's guide](https://developers.openai.com/api/docs/guides/custom-mcp-server). The server advertises MCP tool annotations (`readOnlyHint` / `destructiveHint`) so ChatGPT asks for confirmation before write actions, and includes `search` and `fetch` for Deep Research. Run `npx -y @linearbits/mcp doctor` to verify CORS, OAuth 2.1, and ChatGPT plugin readiness against your endpoint.

### Claude Code

```bash
# Streamable HTTP with OAuth 2.1
claude mcp add --transport http linearbits https://linearbits.com/api/mcp

# Or install the Claude Code plugin + workflow skill
claude plugin marketplace add LinearBits/linear-mcp
claude plugin install linearbits@linearbits
```

### Claude Desktop

1. **Recommended:** Download [`linearbits.mcpb`](https://github.com/LinearBits/linear-mcp/releases/latest/download/linearbits.mcpb) and double-click it, or drag it into Claude Desktop → Settings → Extensions.
2. **Or** run `npx -y @linearbits/mcp install claude-desktop`, or add the bridge to `claude_desktop_config.json` manually:

```json
{
  "mcpServers": {
    "linearbits": {
      "command": "npx",
      "args": ["-y", "@linearbits/mcp"]
    }
  }
}
```

On first use, the bridge opens your browser for OAuth 2.1 sign-in and [stores the tokens](#where-files-are-stored) on your computer. You can also set `LINEARBITS_MCP_TOKEN` to a scoped token from **Profile → Integrations → LinearBits MCP Hub**.

### Cursor

Add to `.cursor/mcp.json` or `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "linearbits": {
      "url": "https://linearbits.com/api/mcp"
    }
  }
}
```

### VS Code / GitHub Copilot

Add to `.vscode/mcp.json`:

```json
{
  "servers": {
    "linearbits": {
      "type": "http",
      "url": "https://linearbits.com/api/mcp"
    }
  }
}
```

### OpenAI Codex CLI

```bash
codex mcp add linearbits --url https://linearbits.com/api/mcp
codex mcp login linearbits --scopes learn:read
```

Or in `~/.codex/config.toml`:

```toml
[mcp_servers.linearbits]
url = "https://linearbits.com/api/mcp"
# Only for a Personal Access Token. Export the variable before you start Codex.
# bearer_token_env_var = "LINEARBITS_MCP_TOKEN"
```

### Google Gemini CLI

```bash
gemini extensions install https://github.com/LinearBits/linear-mcp
```

Or in `~/.gemini/settings.json` (Gemini CLI uses `httpUrl`):

```json
{
  "mcpServers": {
    "linearbits": {
      "httpUrl": "https://linearbits.com/api/mcp"
    }
  }
}
```

### Antigravity

Add to `~/.gemini/antigravity/mcp_config.json` (or copy `plugins/antigravity/` into `~/.gemini/config/plugins/linearbits`):

```json
{
  "mcpServers": {
    "linearbits": {
      "serverUrl": "https://linearbits.com/api/mcp"
    }
  }
}
```

### Windsurf

Add to `~/.codeium/windsurf/mcp_config.json`:

```json
{
  "mcpServers": {
    "linearbits": {
      "serverUrl": "https://linearbits.com/api/mcp"
    }
  }
}
```

### Zed

Add to `~/.config/zed/settings.json`:

```json
{
  "context_servers": {
    "linearbits": {
      "command": "npx",
      "args": ["-y", "@linearbits/mcp"]
    }
  }
}
```

### Cline / Roo Code

For Cline, add to `cline_mcp_settings.json`:

```json
{
  "mcpServers": {
    "linearbits": {
      "type": "streamableHttp",
      "url": "https://linearbits.com/api/mcp"
    }
  }
}
```

For Roo Code, add the same entry to `mcp_settings.json`, with `"type": "streamable-http"`.

The [CLI reference](docs/CLI.md#client-configuration-files) lists the location of every file on macOS, Windows and Linux.

## How it works

```mermaid
flowchart LR
    REMOTE["Client with HTTP support"] -->|"Streamable HTTP + bearer token"| SERVER["https://linearbits.com/api/mcp"]
    LOCAL["Client that starts a local program"] -->|"JSON-RPC over stdin and stdout"| BRIDGE["linearbits-mcp bridge"]
    BRIDGE -->|"Streamable HTTP + bearer token"| SERVER
    BRIDGE <-->|"OAuth tokens"| STORE["tokens.json"]
    BRIDGE -.->|"first sign-in"| CONNECT["linearbits.com/connect"]
    SERVER --> ACCOUNT["Your LinearBits data, limited to the scopes you approved"]
```

Most clients connect to the endpoint directly and handle sign-in themselves. Claude Desktop extensions and Zed start a local program instead and exchange one JSON message per line with it. The bridge forwards each line to the endpoint with your token, then writes the answer back. When a token expires, the bridge refreshes it and repeats the request once. The [architecture guide](docs/ARCHITECTURE.md) covers sign-in, streaming and error handling.

## CLI Commands

Run each command as `npx -y @linearbits/mcp <command>`, or as `node bin/linearbits-mcp.js <command>` from a clone.

| Command                 | Description                                                                                             | Options                                                |
| ----------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `serve` (default)       | Run the stdio ↔ Streamable HTTP bridge                                                                  | `--token`, `--config-dir`                              |
| `install [client...]`   | Add LinearBits to detected or named clients                                                             | `--all`, `--client`, `--local`, `--dry-run`, `--token` |
| `uninstall [client...]` | Remove the `linearbits` entry from client configs                                                       | `--all`, `--client`, `--dry-run`                       |
| `login`                 | Sign in through your browser                                                                                             | `--scopes`, `--all-scopes`, `--config-dir`             |
| `logout`                | Revoke the server grant and delete stored sign-in                                                                        | `--local-only`, `--config-dir`                         |
| `status`                | Show the endpoint, token state, scopes and expiry                                                                        | `--json`, `--token`, `--config-dir`                    |
| `doctor`                | Check OAuth metadata, server card, CORS preflight, ChatGPT/LLM plugin readiness, and live `initialize`/`tools/list`      | `--json`, `--token`, `--config-dir`                    |
| `deeplinks`             | Print setup and one-click install links for ChatGPT, Claude, Cursor and VS Code                                          |                                                        |
| `help`                  | Print usage                                                                                             |                                                        |

Every command accepts `--url <endpoint>`. `--version` and `--help` work on their own. See the [CLI reference](docs/CLI.md) for each option and exit code.

## Environment variables

| Variable                    | Default                                      | Purpose                                                                                                         |
| --------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `LINEARBITS_MCP_URL`        | `https://linearbits.com/api/mcp`             | Endpoint to use, for example on a self-hosted platform. `--url` wins                                            |
| `LINEARBITS_MCP_TOKEN`      | none                                         | Personal Access Token. Skips the browser sign-in. `--token` wins                                                |
| `LINEARBITS_MCP_CONFIG_DIR` | see [below](#where-files-are-stored)         | Folder for stored sign-ins. `--config-dir` wins                                                                 |
| `LINEARBITS_MCP_TIMEOUT_MS` | `30000` for the bridge, `15000` for `doctor` | How long to wait for the server, in milliseconds. A value that is not a positive number is ignored |

## Where files are stored

| File                                   | Contents                                                                                                                                                 |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `~/.config/linearbits-mcp/tokens.json` | OAuth tokens for each endpoint, readable only by you (`0600`). `$XDG_CONFIG_HOME` replaces `~/.config` when set. Windows uses `%APPDATA%\linearbits-mcp` |
| Your client's configuration file       | The `linearbits` entry that `install` writes                                                                                                             |

If you pass `--token` or set `LINEARBITS_MCP_TOKEN` while running `install`, the token is written in plain text into each client's configuration file. Codex is the exception: its entry names the variable instead.

## Permissions & Tool Catalog

| Scope             | Mode           | Tools                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `profile:read`    | Read-only      | `get_my_profile` (also unlocks contact details on `get_resume` when paired with `jobs:read`)                                                                                                                                                                                                                                                                                              |
| `learn:read`      | Read-only      | `search`, `fetch`, `search_learning`, `get_learning_progress`, `get_course_evidence`, `get_course_overview`, `get_lesson`, `get_problem`, `get_problem_solutions`, `get_skill_mastery`, `list_study_plans`, `get_study_plan`, `list_credentials`                                                                                                                                          |
| `learn:write`     | Write (opt-in) | `save_problem_bookmark`, `create_study_plan`                                                                                                                                                                                                                                                                                                                                              |
| `workspace:read`  | Read-only      | `search_workspace`, `list_canvases`, `get_canvas`, `list_bookings`, `get_availability`, `list_tickets`                                                                                                                                                                                                                                                                                    |
| `workspace:write` | Write (opt-in) | `create_canvas`, `append_canvas_note`                                                                                                                                                                                                                                                                                                                                                     |
| `erp:read`        | Read-only      | `list_erp_workspaces`, `search_erp`, `list_erp_entities`, `describe_erp_entity`, `list_erp_records`, `get_erp_record`                                                                                                                                                                                                                                                                     |
| `erp:write`       | Write (opt-in) | `create_erp_record`, `update_erp_record` _(enforces ERP company-role RBAC, validation, lifecycle rules, and audit logs; no hard deletes)_                                                                                                                                                                                                                                                 |
| `jobs:read`       | Read-only      | `get_job`, `list_matches`, `list_applications`, `get_application`, `get_pipeline_summary`, `get_preferences`, `get_credits`, `get_setup_status`, `list_unread_mail`, `list_resumes`, `get_resume`, `list_cover_letters`, `list_answers`, `list_contacts`, `get_contact`, `list_application_timeline`, `list_application_reminders`                            |
| `jobs:write`      | Write (opt-in) | `save_job`, `decide_match`, `update_application_note`, `create_application`, `update_application`, `log_follow_up` _(never sends emails)_, `create_contact`, `update_contact`, `log_contact_touch`, `create_application_timeline_event`, `create_application_reminder`                                                               |

Your assistant sees only the tools that match the scopes you approved and the products your account can use. The ERP tools need a verified email address. Resources (`linearbits://learn/...`, `linearbits://workspace/...`, `linearbits://erp/...`, `linearbits://jobs/...`) and argument completion follow the same scopes.

The approval page starts with read permissions selected. Tick a write permission there to let the assistant make changes. The CLI asks for read permissions only by default; pass `--all-scopes` (or `--scopes all`) for full read + write control, or name specific scopes, then tick them on the approval page:

```bash
npx -y @linearbits/mcp login --all-scopes
# Or request specific scopes:
npx -y @linearbits/mcp login --scopes "learn:read learn:write workspace:read jobs:read erp:read"
```

Approving a match with `decide_match` spends one AI Apply credit. `save_job` only tracks a posting and never submits an application.

## Security & Privacy

- OAuth 2.1 with PKCE S256, Dynamic Client Registration (DCR), Client ID Metadata Documents (CIMD), and rotating refresh tokens. Reusing an old refresh token revokes the connection.
- Bearer-only transport: cookies are never accepted on `/api/mcp`.
- Hidden judge test suites are never exposed. `get_problem` and `get_problem_solutions` return reference solutions in the languages your plan includes.
- Tool calls, resource reads and prompt fetches are recorded in your personal MCP Audit Log, without their arguments or results. A failed call also stores a short error message.
- `logout` revokes the OAuth grant via the server's RFC 7009 endpoint when reachable and deletes the local tokens (pass `--local-only` to skip the network call). You can also revoke any assistant or token under [Profile → Integrations](https://linearbits.com/profile#integrations).

## Troubleshooting

Start with `npx -y @linearbits/mcp doctor`. It prints `✓` for a passed check, `✗` for a failure and `○` for a check it skipped because you are not signed in.

| Symptom                                             | Cause                                                                     | Fix                                                                                        |
| --------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `OAuth authorization failed: access_denied`         | Someone chose **Cancel** on the approval page                             | Run `login` again and choose **Allow access**, or set `LINEARBITS_MCP_TOKEN`               |
| `Timed out waiting for OAuth approval in browser`   | Nobody approved within five minutes                                       | Run `login` again. If no browser opens, copy the printed URL into one on the same computer |
| `○ Local Credentials` in `doctor`                   | You are not signed in with the CLI                                        | Expected when your client signs in itself. Otherwise run `login`                           |
| `✗ Unauthenticated OAuth Challenge`                 | The URL is not a LinearBits MCP endpoint, or a proxy changes the response | Check `--url` and `LINEARBITS_MCP_URL`, and try without the proxy                          |
| `✗ Authenticated initialize` with HTTP 401          | The token or stored sign-in is wrong, expired or revoked                  | Run `login` again, or create a new Personal Access Token in the MCP Hub                    |
| A tool is missing                                   | You did not approve its scope, or your account cannot use the product     | [Reconnect and approve the scope](#permissions--tool-catalog)                              |
| `Skipped Zed -> ...: Could not parse existing JSON` | The settings file contains comments or trailing commas                    | Add the [entry](#install-by-client) by hand. The file was not changed                      |
| `LinearBits MCP request timed out`, `No answer from ...` | The server took longer than the limit                                | Raise `LINEARBITS_MCP_TIMEOUT_MS`                                                          |
| `its security certificate could not be verified`    | A company proxy signs traffic with its own certificate                    | Set `NODE_EXTRA_CA_CERTS` to that certificate's file for the program that starts the bridge |
| `The file defines its MCP servers inline`           | `config.toml` lists its servers with `=` instead of a `[mcp_servers.name]` table | Edit the `linearbits` entry by hand. The file was not changed                         |
| `Could not reach ...`                               | The computer is offline, or the address is wrong or blocked               | Check your connection, `--url` and `LINEARBITS_MCP_URL`                                    |

[`doctor` checks in detail](docs/CLI.md#doctor-checks) · [Support](SUPPORT.md)

## Repository layout

| Path                                         | Contents                                                                      |
| -------------------------------------------- | ----------------------------------------------------------------------------- |
| `bin/`, `src/`                               | The CLI, bridge, OAuth client, installer and diagnostics, in plain JavaScript |
| `.claude-plugin/`, `skills/`, `.mcp.json`    | Claude Code plugin, marketplace entry and workflow skill                      |
| `gemini-extension.json`, `GEMINI.md`         | Gemini CLI extension                                                          |
| `plugins/antigravity/`                       | Antigravity plugin                                                            |
| `mcpb/`                                      | Manifest and icon for the Claude Desktop extension                            |
| `server.json`, `smithery.yaml`, `glama.json` | Registry and directory manifests                                              |
| `scripts/`, `test/`                          | Manifest validation, bundling, registry publishing and tests                  |

## Documentation

| Guide                                 | Read it to                                                           |
| ------------------------------------- | -------------------------------------------------------------------- |
| [CLI reference](docs/CLI.md)          | Look up an option, a configuration file location or a `doctor` check |
| [Architecture](docs/ARCHITECTURE.md)  | Understand the bridge, sign-in and token storage                     |
| [Submissions](docs/SUBMISSIONS.md)    | Release a version or update a registry listing                       |
| [Documentation index](docs/README.md) | See every document in this repository                                |

## Contributing

`npm run check` validates the manifests, runs the tests and builds the `.mcpb` file. There is nothing to install first. Read [Contributing](CONTRIBUTING.md) before you open a pull request, [Support](SUPPORT.md) for help and [Security](SECURITY.md) to report a vulnerability.

## License

MIT — see [LICENSE](./LICENSE).
