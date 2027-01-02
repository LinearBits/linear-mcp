# MCP Registry & Marketplace Submission Guide

This document covers releases and the public registries, directories and marketplaces that `com.linearbits/linearbits` can be listed in. It is for maintainers.

## Release a version

1. Set the new version in `package.json`, `server.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `gemini-extension.json`, `mcpb/manifest.json` and `plugins/antigravity/plugin.json` (`src/constants.js` reads `package.json` automatically). `npm run validate` fails while any of them differ.
2. Run `npm run check` and merge the change to `main`.
3. Push a tag named `v<version>`. [`publish.yml`](../.github/workflows/publish.yml) checks that the tag matches `package.json`, repeats the checks and attaches `linearbits.mcpb` to the GitHub release.
4. The same workflow publishes to npm when the repository has an `NPM_TOKEN` secret. Without it, the run logs a warning and skips npm. Confirm the result with `npm view @linearbits/mcp version`.

## 1. npm Registry (`@linearbits/mcp`)

To publish by hand instead of through the release workflow:

1. Authenticate npm with publish access to `@linearbits`:
   ```bash
   npm login
   ```
2. Verify and publish:
   ```bash
   npm run check
   npm publish --access public
   ```
   `package.json` includes `"mcpName": "com.linearbits/linearbits"`, which the Official MCP Registry validates automatically.

## 2. Official MCP Registry (`registry.modelcontextprotocol.io`)

Feeds the **GitHub MCP Registry**, **VS Code MCP Gallery**, and downstream directories.

1. Generate an Ed25519 domain keypair (once, stored at `~/.config/linearbits-mcp/registry-ed25519.pem`, mode `0600`):
   ```bash
   node scripts/setup-registry-auth.mjs
   ```
2. Set Railway env var `MCP_REGISTRY_AUTH="v=MCPv1; k=ed25519; p=<PUB_B64>"` on `linearbits-app` so `https://linearbits.com/.well-known/mcp-registry-auth` returns `200 OK` (no redirect).
3. Authenticate and publish using `mcp-publisher` (`brew install mcp-publisher`):
   ```bash
   # Once @linearbits/mcp is published on npm:
   node scripts/publish-registry.mjs

   # Or publish only the remote Streamable HTTP server immediately before npm publish:
   node scripts/publish-registry.mjs --remote-only
   ```
   Both forms accept `--key-file <path>` for a key stored elsewhere and `--skip-existing` to succeed when the version is already listed.

## 3. Anthropic Connectors Directory (Claude.ai & Claude Desktop)

- **Server URL:** `https://linearbits.com/api/mcp`
- **Auth:** OAuth 2.1 + PKCE S256 (DCR + CIMD)
- **Documentation URL:** `https://linearbits.com/mcp`
- **Privacy Policy:** `https://linearbits.com/privacy`
- **Terms of Service:** `https://linearbits.com/terms`
- **Server Card:** `https://linearbits.com/.well-known/mcp/server-card.json`
- **Claude Desktop Extension:** `https://github.com/LinearBits/linear-mcp/releases/latest/download/linearbits.mcpb`
- **Claude Code Marketplace:** `claude plugin marketplace add LinearBits/linear-mcp`

## 4. OpenAI / ChatGPT Connectors & Apps Directory

- **Server URL:** `https://linearbits.com/api/mcp`
- **Auth:** OAuth 2.1 + PKCE S256 (supports public DCR, CIMD, and confidential DCR `client_secret_basic`/`client_secret_post`)
- **Deep Research Tools:** Read-only `search` (`{query}`) and `fetch` (`{id}`) tools included under `learn:read`
- **Documentation / Privacy / Terms:** `https://linearbits.com/mcp`, `https://linearbits.com/privacy`, `https://linearbits.com/terms`

## 5. Smithery (`smithery.ai`)

- Submit remote URL `https://linearbits.com/api/mcp` or GitHub repo `https://github.com/LinearBits/linear-mcp`.
- Auto-discovers `https://linearbits.com/.well-known/mcp/server-card.json` and `smithery.yaml`.

## 6. Glama (`glama.ai/mcp/servers`)

- Submit `https://github.com/LinearBits/linear-mcp`.
- Ownership claim verified automatically via `glama.json` (`maintainers: ["ahmedsamirahmedsamir"]`).

## 7. Cursor Directory, PulseMCP, MCP.so & Awesome Lists

- **Cursor Directory:** `https://linearbits.com/api/mcp` + one-click deeplink from `README.md`.
- **Google Gemini CLI Extensions Gallery:** `https://github.com/LinearBits/linear-mcp` (`gemini-extension.json` uses `httpUrl`).
- **Antigravity Plugin:** `plugins/antigravity/` (`plugin.json` + `mcp_config.json` + `skills/linearbits/SKILL.md`).
- **Awesome MCP Servers / Awesome Remote MCP Servers:** Link `https://github.com/LinearBits/linear-mcp` and `https://linearbits.com/mcp`.
