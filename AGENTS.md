# linear-mcp agent instructions

`@linearbits/mcp` is the public zero-dependency stdio-to-Streamable-HTTP OAuth 2.1 bridge, universal client auto-installer, and registry manifest package for LinearBits MCP.

## Layout

- `src/`, `bin/`: plain JavaScript (ES modules, no build step) CLI and bridge source; `npm run build:mcpb` writes `dist/linearbits.mcpb`
- `test/`: automated contract & CLI tests (`npm test`)
- `plugins/`, `mcpb/`, `server.json`, `smithery.yaml`, `glama.json`, `gemini-extension.json`: ecosystem distribution manifests

## Verification

- Keep runtime dependencies at zero — do not add production dependencies without maintainer approval.
- Run `npm run check` (manifest validation, tests, and the `.mcpb` bundle) before committing changes.
- Keep `server.json`, `plugins/`, and `src/` version/tool metadata aligned with `../linear-bits/backend/internal/domains/enterprise/mcp/`.
- Never commit tokens, OAuth secrets, or client credentials.
