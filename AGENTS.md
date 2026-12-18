# linear-mcp agent instructions

`@linearbits/mcp` is the public zero-dependency stdio-to-Streamable-HTTP OAuth 2.1 bridge, universal client auto-installer, and registry manifest package for LinearBits MCP.

## Layout

- `src/`: TypeScript CLI & bridge source (`npm run build` outputs `dist/`)
- `test/`: automated contract & CLI tests (`npm test`)
- `plugins/`, `mcpb/`, `server.json`, `smithery.yaml`, `glama.json`, `gemini-extension.json`: ecosystem distribution manifests

## Verification

- Keep runtime dependencies at zero — do not add production dependencies without maintainer approval.
- Run `npm run typecheck`, `npm test`, and `npm run build` before committing changes.
- Keep `server.json`, `plugins/`, and `src/` version/tool metadata aligned with `../linear-bits/backend/internal/domains/enterprise/mcp/`.
- Never commit tokens, OAuth secrets, or client credentials.
