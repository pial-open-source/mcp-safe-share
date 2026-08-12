# Security policy

## Reporting a vulnerability

Do not open a public issue containing a real secret, private MCP configuration, or sensitive path.

Until a private security contact is published, open a public issue containing only a minimal synthetic reproduction and ask the maintainer for a private reporting channel. Never include the vulnerable production file itself.

## Scope

Security reports are especially welcome for:

- credential values that survive redaction
- configured commands that are executed during inspection
- unsafe file writes
- active content emitted in Markdown reports
- malformed configurations reported as healthy

MCP Safe Share reduces accidental disclosure but cannot prove that arbitrary names, metadata, hostnames, or command arguments are non-sensitive. Always review a generated report before publishing it.
