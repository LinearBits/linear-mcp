# Contributing

Thank you for helping improve `@linearbits/mcp`. This repository covers the CLI, the bridge, client setup and the registry manifests. The server's tools live in [linear-bits](https://github.com/LinearBits/linear-bits) and [linear-job](https://github.com/LinearBits/linear-job); propose new or changed tools there.

## Set up

You need Node.js 20 or later and the `zip` command. CI uses Node.js 24. There are no dependencies to install.

```bash
git clone https://github.com/LinearBits/linear-mcp.git
cd linear-mcp
npm run check
```

You should see `Validated all 8 ecosystem manifests`, a passing test run and `Built dist/linearbits.mcpb`.

To try your change without touching your own sign-in or client settings, use a separate folder and a dry run:

```bash
node bin/linearbits-mcp.js doctor --config-dir /tmp/linearbits-mcp-dev
node bin/linearbits-mcp.js install --all --dry-run
```

## Propose a change

1. Fork the repository and branch from `main`.
2. Make a focused change, with a test in `test/` for changed behavior. Tests use the Node.js test runner with fake responses or a server on your own computer, so they need no account.
3. Run `npm run check`.
4. Open a pull request that says what changed, why, and how you tested it.

## Rules for changes

- Keep runtime dependencies at zero. Ask in an issue before you propose one.
- Standard output belongs to the protocol while the bridge runs. Send logs to standard error.
- Never commit or log tokens, authorization codes or client secrets.
- Change version numbers only as part of a [release](docs/SUBMISSIONS.md#release-a-version). `npm run validate` checks that every manifest agrees.
- When tools change on the server, update the tables in `README.md` and `GEMINI.md`. The [architecture guide](docs/ARCHITECTURE.md#where-tools-are-defined) says where they are defined.

## Add a client

1. Add a definition to `getClientDefinitions` in `src/clients.js`, with the file for macOS, Windows and Linux.
2. Cover it in `test/clients.test.mjs`.
3. Add its section to the [README](README.md#install-by-client) and its file to the [CLI reference](docs/CLI.md#client-configuration-files).
4. Test it with the real client and say which version you used.

## License

This repository uses the [MIT License](LICENSE). Contribute only work you have the right to submit, and mark anything you did not write with its source and license.

Report vulnerabilities through the [security policy](SECURITY.md), not in issues or pull requests. For questions, see [Support](SUPPORT.md).
