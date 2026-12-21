# Security

Report vulnerabilities privately. Use the address in [LinearBits' security contact file](https://linearbits.com/.well-known/security.txt) and put **LinearBits MCP** in the subject. If this repository's **Security** tab offers **Report a vulnerability**, you can use that instead.

Keep vulnerability details out of issues and pull requests.

## What to include

- The version (`node bin/linearbits-mcp.js --version`) or commit, your operating system and the client you used.
- What you observed, who could be affected and the impact.
- Minimal steps that use your own account and synthetic data. A proposed fix is welcome.

Remove access tokens, refresh tokens, authorization codes and personal data from logs and screenshots. Never attach `tokens.json` or a client configuration file that contains a token.

## If a token is exposed

1. Revoke the connection or token under [Profile → Integrations](https://linearbits.com/profile#integrations).
2. Run `node bin/linearbits-mcp.js logout` to delete the local copy.
3. If you ran `install` with a token, remove it from the client configuration files listed in the [CLI reference](docs/CLI.md#client-configuration-files).

## Scope

This policy covers the bridge, the installer, the sign-in code and the manifests in this repository. Report problems in the server or website under the [platform's security policy](https://github.com/LinearBits/linear-bits/blob/main/SECURITY.md).

The [architecture guide](docs/ARCHITECTURE.md#sign-in) explains how tokens are obtained and stored. Use [Support](SUPPORT.md) for ordinary defects and questions.
