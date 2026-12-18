# MCP Registry & Marketplace Submission Guide

This document tracks every public LLM MCP registry, directory, and marketplace where `com.linearbits/linearbits` is listed or submitted.

## 1. npm Registry (`@linearbits/mcp`)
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

1. Generate an Ed25519 domain keypair (once):
   ```bash
   openssl genpkey -algorithm Ed25519 -out ~/.config/linearbits-mcp/registry-key.pem
   PUB_B64=$(openssl pkey -in ~/.config/linearbits-mcp/registry-key.pem -pubout -outform DER | tail -c 32 | base64)
   echo "v=MCPv1; k=ed25519; p=${PUB_B64}"
   ```
2. Set Railway env var `MCP_REGISTRY_AUTH="v=MCPv1; k=ed25519; p=${PUB_B64}"` on `linearbits-app` so `https://linearbits.com/.well-known/mcp-registry-auth` returns `200 OK` (no redirect).
3. Authenticate and publish using `mcp-publisher`:
   ```bash
   PRIV_HEX=$(openssl pkey -in ~/.config/linearbits-mcp/registry-key.pem -outform DER | tail -c 32 | xxd -p -c 64)
   mcp-publisher login http --domain=linearbits.com --private-key="$PRIV_HEX"
   mcp-publisher publish
   ```
   *(If `@linearbits/mcp` is not yet on npm, temporarily publish with only `remotes` and re-publish with `packages` right after `npm publish`.)*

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
