# MCP Safe Share

Generate a **redacted, shareable diagnostic report** for your MCP setup without starting a single server.

When an MCP server fails, people often paste their entire config into Reddit, Discord, or a GitHub issue. Those files can contain API keys, tokens, private paths, and duplicated definitions spread across Claude Code, Codex, OpenCode, Cursor, Gemini CLI, and VS Code.

MCP Safe Share finds those configurations, removes credential values, checks common static problems, and produces Markdown you can review before posting.

## Quick start

```bash
npx mcp-safe-share
```

Inspect one file:

```bash
npx mcp-safe-share --path ~/.codex/config.toml
```

Create a report for a GitHub issue:

```bash
npx mcp-safe-share --output mcp-report.md
```

Machine-readable output:

```bash
npx mcp-safe-share --format json
```

## What it checks

- MCP configs across Claude Code, Claude Desktop, Codex, OpenCode, Cursor, Gemini CLI, and VS Code
- likely plaintext credentials in environment variables and headers
- commands missing from `PATH`
- absolute file paths that no longer exist
- duplicate server definitions
- configuration drift between clients
- malformed JSON, JSONC, and supported Codex TOML sections

## Safety model

- **Read only:** it never changes a config file.
- **Static:** it never starts or connects to an MCP server.
- **Redacted:** secret-like values and every environment/header value are removed before output.
- **Local:** it makes no network request and has no telemetry.
- **Reviewable:** you should still read the report before posting it publicly.

This tool is designed to make accidental disclosure less likely, not to guarantee that arbitrary configuration files contain no sensitive metadata. Server names, command names, URLs, arguments, and file paths can themselves be private.

## Supported configuration shapes

The first release supports the common JSON/JSONC forms using `mcpServers`, `servers`, or OpenCode's `mcp` object, plus standard Codex `[mcp_servers.<name>]` TOML sections. Configuration formats evolve quickly, so reproducible examples are welcome as issues.

## Development

```bash
npm test
npm run check
node src/cli.js --help
```

The project deliberately has zero runtime dependencies.

## Contributing

Bug reports and pull requests are welcome. Please use synthetic credentials and anonymized paths in fixtures and issues. Never submit a real MCP config without reviewing and redacting it first.

## License

MIT
