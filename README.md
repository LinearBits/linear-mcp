# LinearBits MCP Server (`com.linearbits/linearbits`)

Connect **Claude, ChatGPT, Cursor, VS Code, Codex, Gemini CLI, Antigravity, Windsurf, Zed, Cline, and Roo Code** to your LinearBits learning progress, coding problems, study plans, workspace canvases, ERP workspaces, and Jobs pipeline.

- **Remote Streamable HTTP Endpoint:** `https://linearbits.com/api/mcp`
- **Authentication:** OAuth 2.1 + PKCE S256 (DCR + CIMD + optional confidential DCR) or scoped Personal Access Tokens (`lb_pat_...`)
- **Public Install & Reference Page:** [https://linearbits.com/mcp](https://linearbits.com/mcp)
- **MCP Server Card:** [https://linearbits.com/.well-known/mcp/server-card.json](https://linearbits.com/.well-known/mcp/server-card.json)
- **Registry ID:** `com.linearbits/linearbits`

---

## One-Click Install

- **Cursor:** [Install LinearBits in Cursor](https://cursor.com/en/install-mcp?name=linearbits&config=eyJ1cmwiOiJodHRwczovL2xpbmVhcmJpdHMuY29tL2FwaS9tY3AifQ%3D%3D)
- **VS Code:** [Install LinearBits in VS Code](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522linearbits%2522%252C%2522type%2522%253A%2522http%2522%252C%2522url%2522%253A%2522https%253A%252F%252Flinearbits.com%252Fapi%252Fmcp%2522%257D)
- **VS Code Insiders:** [Install in VS Code Insiders](https://insiders.vscode.dev/redirect?url=vscode-insiders%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522linearbits%2522%252C%2522type%2522%253A%2522http%2522%252C%2522url%2522%253A%2522https%253A%252F%252Flinearbits.com%252Fapi%252Fmcp%2522%257D)
- **Claude Desktop Extension (`.mcpb`):** [Download `linearbits.mcpb`](https://github.com/LinearBits/linear-mcp/releases/latest/download/linearbits.mcpb)
- **Claude.ai:** Open [Settings → Connectors](https://claude.ai/settings/connectors) and add `https://linearbits.com/api/mcp`
- **ChatGPT:** Open [Settings → Connectors](https://chatgpt.com/#settings/Connectors) and add `https://linearbits.com/api/mcp` (includes Deep Research `search` & `fetch`)

### Universal Auto-Installer CLI

Auto-detect and configure every installed local client in one command:

```bash
npx -y @linearbits/mcp install
```

Or target specific clients (`claude-desktop`, `claude-code`, `cursor`, `vscode`, `windsurf`, `codex`, `gemini-cli`, `antigravity`, `zed`, `cline`, `roo-code`):

```bash
npx -y @linearbits/mcp install cursor vscode claude-desktop
```

---

## Install by Client

### Claude Code
```bash
# Streamable HTTP with OAuth 2.1
claude mcp add --transport http linearbits https://linearbits.com/api/mcp

# Or install the Claude Code plugin + workflow skill
claude plugin marketplace add LinearBits/linear-mcp
claude plugin install linearbits@linearbits
```

### Claude Desktop
1. **Recommended:** Download [`linearbits.mcpb`](https://github.com/LinearBits/linear-mcp/releases/latest/download/linearbits.mcpb) and double-click (or drag into Claude Desktop → Settings → Extensions).
2. **Or** add to `claude_desktop_config.json`:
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
On first launch, `@linearbits/mcp` opens your browser for OAuth 2.1 sign-in and caches rotating tokens in `~/.config/linearbits-mcp/tokens.json` (`0600`). You can also set `LINEARBITS_MCP_TOKEN` to a scoped PAT from **Profile → Integrations → LinearBits MCP Hub**.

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
```
Or in `~/.codex/config.toml`:
```toml
[mcp_servers.linearbits]
url = "https://linearbits.com/api/mcp"
bearer_token_env_var = "LINEARBITS_MCP_TOKEN"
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
      "command": {
        "path": "npx",
        "args": ["-y", "@linearbits/mcp"]
      }
    }
  }
}
```

### Cline / Roo Code
Add to `cline_mcp_settings.json`:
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

---

## CLI Commands

| Command | Description |
| --- | --- |
| `npx -y @linearbits/mcp` | Run the stdio ↔ Streamable HTTP MCP bridge (OAuth 2.1 + SSE) |
| `npx -y @linearbits/mcp install [clients...]` | Configure installed LLM clients non-destructively (`--all`, `--dry-run`, `--token`) |
| `npx -y @linearbits/mcp login` | Authenticate via OAuth 2.1 + PKCE in your browser |
| `npx -y @linearbits/mcp logout` | Remove locally stored OAuth credentials |
| `npx -y @linearbits/mcp status` | Inspect stored authentication & scopes |
| `npx -y @linearbits/mcp doctor` | Verify OAuth metadata, Server Card, CORS, and live `initialize` + `tools/list` |
| `npx -y @linearbits/mcp deeplinks` | Print Cursor and VS Code one-click deeplinks |

---

## Permissions & Tool Catalog

| Scope | Mode | Tools |
| --- | --- | --- |
| `learn:read` | Read-only | `search`, `fetch`, `search_learning`, `get_learning_progress`, `get_course_evidence`, `get_course_overview`, `get_lesson`, `get_problem`, `get_problem_solutions`, `get_skill_mastery`, `list_study_plans`, `get_study_plan`, `list_credentials` |
| `learn:write` | Write (opt-in) | `save_problem_bookmark`, `create_study_plan` |
| `workspace:read` | Read-only | `search_workspace`, `list_canvases`, `get_canvas`, `list_bookings`, `list_tickets` |
| `workspace:write` | Write (opt-in) | `create_canvas`, `append_canvas_note` |
| `erp:read` | Read-only | `list_erp_workspaces`, `search_erp` |
| `jobs:read` | Read-only | `search_jobs` *(deprecated)*, `get_job`, `list_matches`, `list_applications`, `get_application`, `get_pipeline_summary`, `get_preferences`, `get_credits`, `get_setup_status`, `list_unread_mail`, `list_resumes`, `get_resume`, `list_cover_letters`, `list_answers` |
| `jobs:write` | Write (opt-in) | `save_job`, `decide_match`, `set_autopilot` *(deprecated; `running=false` only)*, `update_application_note` |

Resources (`linearbits://learn/...`, `linearbits://workspace/...`, `linearbits://erp/...`, `linearbits://jobs/...`) and prompts (`continue_learning`, `debug_problem`, `build_study_plan`, `plan_job_search`, `prepare_for_role`, `draft_follow_up`) with `completion/complete` are gated by the same scopes.

---

## Security & Privacy

- OAuth 2.1 + PKCE S256, Dynamic Client Registration (DCR), Client ID Metadata Documents (CIMD), and rotating refresh tokens with reuse revocation.
- Bearer-only transport — cookies are never accepted on `/api/mcp`.
- Hidden judge test suites are never exposed; open reference solutions are available to signed-in members via `get_problem` and `get_problem_solutions`.
- Every tool call, resource read, and prompt fetch is recorded in your personal MCP Audit Log without storing sensitive payloads.
- Revoke any assistant or token anytime at [https://linearbits.com/profile#integrations](https://linearbits.com/profile#integrations).

## License

MIT — see [LICENSE](./LICENSE).

