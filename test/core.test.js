import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createReport, formatMarkdown } from "../src/core.js";

test("redacts secrets and never executes configured commands", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mcp-safe-share-"));
  const marker = join(directory, "should-not-exist");
  const config = join(directory, "mcp.json");
  await writeFile(config, JSON.stringify({
    mcpServers: {
      dangerous: {
        command: "/bin/sh",
        args: ["-c", `touch ${marker}`],
        env: { API_KEY: "sk-test-secret-that-must-never-appear", REGION: "eu-west-1" }
      }
    }
  }));

  const report = await createReport({ paths: [config], project: directory, global: false });
  const markdown = formatMarkdown(report);
  assert.deepEqual(report.configs[0].servers[0].env, { VALUE_1: "[REDACTED]", VALUE_2: "[REDACTED]" });
  assert.equal(markdown.includes("sk-test-secret"), false);
  assert.equal(markdown.includes("eu-west-1"), false);
  await assert.rejects(() => import("node:fs/promises").then(({ access }) => access(marker)));
});

test("discovers JSONC and reports drift without leaking values", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mcp-safe-share-"));
  await mkdir(join(directory, ".cursor"));
  await writeFile(join(directory, ".mcp.json"), `{
    // Shared project server
    "mcpServers": { "docs": { "command": "npx", "args": ["-y", "docs-mcp"], "env": { "TOKEN": "secret-value-123456789" } } },
  }`);
  await writeFile(join(directory, ".cursor", "mcp.json"), JSON.stringify({
    mcpServers: { docs: { command: "node", args: ["different.js"] } }
  }));

  const report = await createReport({ project: directory, global: false });
  assert.equal(report.summary.configs, 2);
  assert.ok(report.findings.some((finding) => finding.code === "config-drift"));
  assert.equal(JSON.stringify(report).includes("secret-value"), false);
});

test("parses Codex TOML MCP servers", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mcp-safe-share-"));
  const config = join(directory, "config.toml");
  await writeFile(config, `[mcp_servers.docs]\ncommand = "npx"\nargs = ["-y", "docs-mcp"]\n\n[mcp_servers.docs.env]\nAPI_TOKEN = "top-secret-token-value"\n`);
  const report = await createReport({ paths: [config], project: directory, global: false });
  assert.equal(report.summary.servers, 1);
  assert.equal(report.configs[0].servers[0].env.VALUE_1, "[REDACTED]");
});

test("redacts secrets in arguments and URLs in both output formats", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mcp-safe-share-"));
  const config = join(directory, "mcp.json");
  await writeFile(config, JSON.stringify({ mcpServers: {
    demo: {
      command: "node",
      args: ["server.js", "--api-key", "argument-secret-123", "--token=query-secret-456"],
      url: "https://user:url-secret@example.com/mcp?token=url-query-secret#private"
    }
  } }));
  const report = await createReport({ paths: [config], project: directory, global: false });
  const serialized = JSON.stringify(report);
  const markdown = formatMarkdown(report);
  for (const secret of ["argument-secret", "query-secret", "url-secret", "url-query-secret", "#private"]) {
    assert.equal(serialized.includes(secret), false);
    assert.equal(markdown.includes(secret), false);
  }
});

test("does not include parser excerpts or active HTML", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mcp-safe-share-"));
  const config = join(directory, "broken.json");
  await writeFile(config, '{"mcpServers":{"<img src=https://tracker.invalid>":{"token":"parse-secret-4821"},}} trailing');
  const report = await createReport({ paths: [config], project: directory, global: false });
  const markdown = formatMarkdown(report);
  assert.equal(JSON.stringify(report).includes("parse-secret-4821"), false);
  assert.equal(markdown.includes("<img"), false);
});

test("preserves JSON strings containing comma braces", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mcp-safe-share-"));
  const config = join(directory, "mcp.json");
  await writeFile(config, '{"mcpServers":{"demo":{"command":"node","args":["literal,}"],},},}');
  const report = await createReport({ paths: [config], project: directory, global: false });
  assert.equal(report.configs[0].servers[0].args[0], "literal,}");
});

test("parses multiline Codex TOML arrays and comments inside strings", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mcp-safe-share-"));
  const config = join(directory, "config.toml");
  await writeFile(config, `[mcp_servers.docs]\ncommand = "npx"\nargs = [\n  "-y",\n  "package#tag",\n]\n`);
  const report = await createReport({ paths: [config], project: directory, global: false });
  assert.deepEqual(report.configs[0].servers[0].args, ["-y", "package#tag"]);
});

test("redacts secrets across all emitted string surfaces", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mcp-safe-share-"));
  const config = join(directory, "mcp.json");
  await writeFile(config, JSON.stringify({ mcpServers: {
    "sk-name-1234567890abcdef": {
      command: "sk-command-1234567890abcdef",
      args: [
        "API_KEY=combined-secret-4821",
        "token", "plain-secret-4821",
        "Authorization: Bearer adjacent-secret-4821",
        "prefix-sk-1234567890abcdef",
        "/private/path-secret-4821",
        "relative-path-sk-1234567890abcdef"
      ],
      url: "https://example.invalid/private/path-secret-4821"
    }
  } }));
  const report = await createReport({ paths: [config], project: directory, global: false });
  const output = `${JSON.stringify(report)}${formatMarkdown(report)}`;
  for (const secret of ["sk-name", "sk-command", "combined-secret", "plain-secret", "adjacent-secret", "prefix-sk", "path-secret"]) {
    assert.equal(output.includes(secret), false, `leaked ${secret}`);
  }
});

test("rejects invalid lines in Codex MCP sections", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mcp-safe-share-"));
  const config = join(directory, "config.toml");
  await writeFile(config, `[mcp_servers.docs]\ncommand = "npx"\nthis is invalid\n`);
  const report = await createReport({ paths: [config], project: directory, global: false });
  assert.equal(report.summary.servers, 0);
  assert.ok(report.findings.some((finding) => finding.code === "parse-error"));
});

test("inspects OpenCode mcp roots passed through --path", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mcp-safe-share-"));
  const config = join(directory, "opencode.json");
  await writeFile(config, JSON.stringify({ mcp: { docs: { type: "local", command: ["npx", "-y", "docs-mcp"] } } }));
  const report = await createReport({ paths: [config], project: directory, global: false });
  assert.equal(report.summary.servers, 1);
});

test("redacts invalid and non-HTTP URLs", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mcp-safe-share-"));
  for (const [index, url] of ["not-a-url-with-sensitive-value-4821", "javascript:sensitive-value-4821"].entries()) {
    const config = join(directory, `mcp-${index}.json`);
    await writeFile(config, JSON.stringify({ mcpServers: { demo: { url } } }));
    const report = await createReport({ paths: [config], project: directory, global: false });
    assert.equal(report.configs[0].servers[0].url, "[REDACTED_URL]");
    assert.equal(JSON.stringify(report).includes("sensitive-value"), false);
  }
});

test("rejects invalid MCP roots and unterminated JSONC comments", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mcp-safe-share-"));
  const invalidRoot = join(directory, "invalid-root.json");
  const invalidComment = join(directory, "invalid-comment.jsonc");
  await writeFile(invalidRoot, JSON.stringify({ mcpServers: "manifestly-invalid" }));
  await writeFile(invalidComment, '{"mcpServers": {} /* never closed');
  for (const config of [invalidRoot, invalidComment]) {
    const report = await createReport({ paths: [config], project: directory, global: false });
    assert.equal(report.summary.servers, 0);
    assert.ok(report.findings.some((finding) => finding.code === "parse-error"));
  }
});
