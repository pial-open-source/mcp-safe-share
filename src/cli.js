#!/usr/bin/env node

import { writeFile } from "node:fs/promises";
import process from "node:process";
import { createReport, formatMarkdown } from "./core.js";

function usage() {
  return `mcp-safe-share

Create a redacted MCP configuration report that is safe to paste into an issue.

Usage:
  mcp-safe-share [options]

Options:
  --path <file>       Inspect a specific config file (repeatable)
  --format <type>     markdown (default) or json
  --output <file>     Write the report to a file
  --project <dir>     Project directory to inspect (default: current directory)
  --no-global         Skip user-level configuration files
  --help              Show this help
  --version           Show the version

MCP servers are never started. Output is redacted before formatting.`;
}

function parseArgs(argv) {
  const options = { paths: [], format: "markdown", project: process.cwd(), global: true };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help") options.help = true;
    else if (argument === "--version") options.version = true;
    else if (argument === "--no-global") options.global = false;
    else if (["--path", "--format", "--output", "--project"].includes(argument)) {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`${argument} requires a value`);
      index += 1;
      if (argument === "--path") options.paths.push(value);
      else options[argument.slice(2)] = value;
    } else throw new Error(`Unknown option: ${argument}`);
  }

  if (!new Set(["markdown", "json"]).has(options.format)) {
    throw new Error("--format must be markdown or json");
  }
  return options;
}

try {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    process.exit(0);
  }
  if (options.version) {
    console.log("0.1.0");
    process.exit(0);
  }

  const report = await createReport(options);
  const output = options.format === "json"
    ? `${JSON.stringify(report, null, 2)}\n`
    : formatMarkdown(report);

  if (options.output) await writeFile(options.output, output, { mode: 0o600 });
  else process.stdout.write(output);
} catch (error) {
  console.error(`mcp-safe-share: ${error.message}`);
  process.exitCode = 1;
}
