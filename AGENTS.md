# linear-mcp agent instructions

`@linearbits/mcp` is the public zero-dependency stdio-to-Streamable-HTTP OAuth 2.1 bridge, universal client auto-installer, and registry manifest package for LinearBits MCP.

## Layout

- `src/`, `bin/`: plain JavaScript (ES modules, no build step) CLI and bridge source; `npm run build:mcpb` writes `dist/linearbits.mcpb`
- `test/`: automated contract & CLI tests (`npm test`)
- `.claude-plugin/`, `skills/`, `plugins/`, `mcpb/`, `server.json`, `smithery.yaml`, `glama.json`, `gemini-extension.json`: ecosystem distribution manifests
- `docs/`: CLI reference, architecture and release guides (`docs/README.md` is the index)

## Verification

- Keep runtime dependencies at zero — do not add production dependencies without maintainer approval.
- Run `npm run check` (manifest validation, tests, and the `.mcpb` bundle) before committing changes.
- Keep `server.json`, `plugins/`, and `src/` version/tool metadata aligned with the platform. Scopes are defined in `../linear-bits/backend/internal/domains/enterprise/mcp/`; tools are registered in `../linear-bits/backend/internal/app/mcp*.go` and `../linear-job/backend/jobs/mcp_*.go`. The tool tables in `README.md` and `GEMINI.md` must match them.
- Never commit tokens, OAuth secrets, or client credentials.

## Cross-repo engineering standards

Follow the canonical [LinearBits cross-repo standards](https://github.com/LinearBits/.github/blob/main/standards/INDEX.md) (local sibling path: `../.github/standards/INDEX.md`).

- Before any non-trivial change or refactor (>1 file, core/shared code, public contract, DB schema, or dependency), read `LLM-PLAYBOOK.md` and write the pre-refactor Change Contract.
- Follow the matching `languages/*.md` guide, `ARCHITECTURE-AND-EXTENSIBILITY.md`, `LOGGING-ERRORS-AND-OBSERVABILITY.md`, and `CANONICAL-LIBRARIES.md`.
- Repo-specific rules in this file narrow or override org defaults only where explicitly stated. Never add unapproved libraries, bypass extension points, or drive-by rewrite unrelated files.
