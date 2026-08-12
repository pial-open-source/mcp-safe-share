import { constants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";
import process from "node:process";

const SECRET_KEY = /(api.?key|token|secret|password|passwd|authorization|cookie|credential|private.?key)/i;
const SECRET_VALUE = /^(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-\S+|Bearer\s+\S+|AKIA[A-Z0-9]{16})$/i;
const EMBEDDED_SECRET = /(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[^\s"']+|Bearer\s+[^\s"']+|AKIA[A-Z0-9]{16})/gi;
const PLACEHOLDER = /^(?:\$\{[^}]+\}|\{env:[^}]+\}|<[^>]+>|YOUR[_-]|REPLACE[_-]|env\.)/i;

const globalCandidates = (home) => [
  ["Claude Code", join(home, ".claude.json")],
  ["Claude Code", join(home, ".claude", "mcp.json")],
  ["Claude Desktop", join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json")],
  ["Cursor", join(home, ".cursor", "mcp.json")],
  ["OpenCode", join(home, ".config", "opencode", "opencode.json")],
  ["OpenCode", join(home, ".config", "opencode", "opencode.jsonc")],
  ["Codex", join(home, ".codex", "config.toml")],
  ["Gemini CLI", join(home, ".gemini", "settings.json")],
  ["VS Code", join(home, "Library", "Application Support", "Code", "User", "mcp.json")]
];

const projectCandidates = (project) => [
  ["Claude Code", join(project, ".mcp.json")],
  ["Cursor", join(project, ".cursor", "mcp.json")],
  ["OpenCode", join(project, "opencode.json")],
  ["OpenCode", join(project, "opencode.jsonc")],
  ["Codex", join(project, ".codex", "config.toml")],
  ["Gemini CLI", join(project, ".gemini", "settings.json")],
  ["VS Code", join(project, ".vscode", "mcp.json")]
];

async function exists(path) {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function displayPath(path, home, project) {
  if (path === project || path.startsWith(`${project}${sep}`)) return `./${relative(project, path)}`;
  if (path === home || path.startsWith(`${home}${sep}`)) return `~/${relative(home, path)}`;
  return "<custom-path>";
}

function stripJsonComments(input) {
  let output = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    const next = input[index + 1];
    if (inString) {
      output += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      output += char;
    } else if (char === "/" && next === "/") {
      while (index < input.length && input[index] !== "\n") index += 1;
      output += "\n";
    } else if (char === "/" && next === "*") {
      index += 2;
      while (index < input.length && !(input[index] === "*" && input[index + 1] === "/")) index += 1;
      if (index >= input.length) throw new Error("Unterminated JSONC block comment");
      index += 1;
    } else output += char;
  }
  let cleaned = "";
  inString = false;
  escaped = false;
  for (let index = 0; index < output.length; index += 1) {
    const char = output[index];
    if (inString) {
      cleaned += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    if (char === ",") {
      let next = index + 1;
      while (/\s/.test(output[next] ?? "")) next += 1;
      if (output[next] === "}" || output[next] === "]") continue;
    }
    cleaned += char;
  }
  return cleaned;
}

function parseTomlValue(value) {
  const trimmed = removeTomlTrailingCommas(value.trim());
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) return JSON.parse(trimmed);
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    return JSON.parse(trimmed.replace(/([,{]\s*)([A-Za-z_][\w-]*)\s*=/g, '$1"$2":'));
  }
  if (trimmed === "true" || trimmed === "false") return trimmed === "true";
  return trimmed;
}

function removeTomlTrailingCommas(value) {
  let output = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (inString) {
      output += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    if (char === ",") {
      let next = index + 1;
      while (/\s/.test(value[next] ?? "")) next += 1;
      if (value[next] === "]" || value[next] === "}") continue;
    }
    output += char;
  }
  return output;
}

function parseCodexToml(input) {
  const servers = {};
  let current;
  const lines = input.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    let line = stripTomlComment(lines[index]).trim();
    if (!line) continue;
    const section = line.match(/^\[mcp_servers\.([^.\]]+)(?:\.([^.\]]+))?\]$/);
    if (section) {
      current = servers[section[1]] ??= {};
      if (section[2]) current = current[section[2]] ??= {};
      continue;
    }
    if (!current) continue;
    let pair = line.match(/^([\w-]+)\s*=\s*(.+)$/);
    if (pair && (["[", "{"].includes(pair[2].trim()[0]))) {
      const opening = pair[2].trim()[0];
      const closing = opening === "[" ? "]" : "}";
      while (!isBalancedTomlValue(pair[2], opening, closing) && index + 1 < lines.length) {
        index += 1;
        line += ` ${stripTomlComment(lines[index]).trim()}`;
        pair = line.match(/^([\w-]+)\s*=\s*(.+)$/);
      }
    }
    if (pair) current[pair[1]] = parseTomlValue(pair[2]);
    else if (current) throw new Error("Unsupported or invalid TOML in an MCP server section");
  }
  return servers;
}

function stripTomlComment(line) {
  let inString = false;
  let escaped = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === "#") return line.slice(0, index);
  }
  return line;
}

function isBalancedTomlValue(value, opening, closing) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (const char of value) {
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === opening) depth += 1;
    else if (char === closing) depth -= 1;
  }
  return depth === 0;
}

function extractServers(config, client) {
  const servers = client === "OpenCode" || client === "Custom"
    ? config.mcp ?? config.mcpServers ?? config.servers ?? {}
    : client === "VS Code"
      ? config.servers ?? config.mcpServers ?? {}
      : config.mcpServers ?? config.servers ?? {};
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
    throw new Error("MCP server root must be an object");
  }
  return servers;
}

function normalizeServer(name, raw) {
  const commandArray = Array.isArray(raw.command) ? raw.command : null;
  const command = commandArray?.[0] ?? raw.command ?? null;
  const args = commandArray ? [...commandArray.slice(1), ...(raw.args ?? [])] : (raw.args ?? []);
  const url = raw.url ?? raw.serverUrl ?? null;
  const env = raw.env ?? raw.environment ?? {};
  const headers = raw.headers ?? {};
  return { name, command, args, url, env, headers, enabled: raw.enabled !== false && raw.disabled !== true };
}

function isSecret(key, value) {
  if (SECRET_KEY.test(key)) return true;
  return typeof value === "string" && SECRET_VALUE.test(value.trim());
}

function redactMap(map) {
  return Object.fromEntries(Object.entries(map).map(([, value], index) => [
    `VALUE_${index + 1}`,
    PLACEHOLDER.test(String(value)) ? "[ENV_REFERENCE]" : "[REDACTED]"
  ]));
}

function hasPlaintextSecret(map) {
  return Object.entries(map).some(([key, value]) => isSecret(key, value) && !PLACEHOLDER.test(String(value)));
}

async function commandExists(command) {
  if (!command || command.includes("${") || command.includes("{env:")) return true;
  if (isAbsolute(command)) return exists(command);
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (directory && await exists(join(directory, command))) return true;
  }
  return false;
}

function safePath(path) {
  return isAbsolute(path) ? "<absolute-path>" : sanitizeString(path);
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "[REDACTED_URL]";
    url.username = "";
    url.password = "";
    url.pathname = "/";
    url.search = "";
    url.hash = "";
    return sanitizeString(url.toString());
  } catch {
    return "[REDACTED_URL]";
  }
}

function sanitizeString(value) {
  const string = String(value);
  if (SECRET_VALUE.test(string)) return "[REDACTED]";
  return string.replace(EMBEDDED_SECRET, "[REDACTED]");
}

function isSensitiveLabel(value) {
  return /^(?:--?)?(?:api[-_]?key|token|secret|password|passwd|authorization|auth|credential|cookie|private[-_]?key)$/i.test(value);
}

function sanitizeArgs(args) {
  const output = [];
  let redactNext = false;
  for (const raw of args) {
    const value = String(raw);
    if (redactNext) {
      output.push("[REDACTED]");
      redactNext = false;
      continue;
    }
    const assignment = value.match(/^((?:--?)?[A-Za-z_][\w.-]*)=(.*)$/);
    if (assignment) {
      output.push(`${sanitizeString(assignment[1])}=[REDACTED]`);
      continue;
    }
    if (isSensitiveLabel(value)) {
      output.push(sanitizeString(value));
      redactNext = true;
      continue;
    }
    if (/^authorization\s*:/i.test(value)) output.push("Authorization: [REDACTED]");
    else if (SECRET_VALUE.test(value)) output.push("[REDACTED]");
    else if (/^https?:\/\//i.test(value)) output.push(safeUrl(value));
    else output.push(safePath(sanitizeString(value)));
  }
  return output;
}

async function inspectConfig(candidate, context) {
  const [client, path] = candidate;
  const source = displayPath(path, context.home, context.project);
  try {
    const input = await readFile(path, "utf8");
    const parsedServers = path.endsWith(".toml")
      ? parseCodexToml(input)
      : extractServers(JSON.parse(stripJsonComments(input)), client);
    const servers = [];
    const findings = [];

    for (const [name, raw] of Object.entries(parsedServers)) {
      if (!raw || typeof raw !== "object") continue;
      const server = normalizeServer(name, raw);
      const plaintext = hasPlaintextSecret(server.env) || hasPlaintextSecret(server.headers);
      const safeName = sanitizeString(name);
      if (plaintext) findings.push({ severity: "high", code: "plaintext-secret", server: safeName, source, message: "Possible plaintext credential detected; its value was removed from this report." });
      if (server.command && !await commandExists(server.command)) findings.push({ severity: "medium", code: "missing-command", server: safeName, source, message: `Command not found on PATH: ${safePath(server.command)}` });
      for (const argument of server.args) {
        if (typeof argument === "string" && isAbsolute(argument) && !await exists(argument)) {
          findings.push({ severity: "medium", code: "missing-path", server: safeName, source, message: `Referenced path does not exist: ${safePath(argument)}` });
        }
      }
      servers.push({
        ...server,
        name: safeName,
        command: server.command ? safePath(server.command) : null,
        args: sanitizeArgs(server.args),
        url: server.url ? safeUrl(server.url) : null,
        env: redactMap(server.env),
        headers: redactMap(server.headers)
      });
    }
    return { config: { client, source, servers }, findings };
  } catch (error) {
    return {
      config: { client, source, servers: [] },
      findings: [{ severity: "medium", code: "parse-error", source, message: "Could not parse this configuration file." }]
    };
  }
}

function addDriftFindings(configs, findings) {
  const byName = new Map();
  for (const config of configs) {
    for (const server of config.servers) {
      const entries = byName.get(server.name) ?? [];
      entries.push({ client: config.client, source: config.source, server });
      byName.set(server.name, entries);
    }
  }
  for (const [name, entries] of byName) {
    if (entries.length < 2) continue;
    const signatures = new Set(entries.map(({ server }) => JSON.stringify({ command: server.command, args: server.args, url: server.url, env: Object.keys(server.env).sort() })));
    findings.push({
      severity: signatures.size > 1 ? "medium" : "info",
      code: signatures.size > 1 ? "config-drift" : "duplicate-server",
      server: sanitizeString(name),
      source: entries.map(({ client, source }) => `${client}: ${source}`).join(", "),
      message: signatures.size > 1 ? "The same server name has different configurations across clients." : "The same server is configured in multiple clients."
    });
  }
}

export async function createReport(options = {}) {
  const home = homedir();
  const project = resolve(options.project ?? process.cwd());
  let candidates;
  if (options.paths?.length) {
    candidates = options.paths.map((path) => [path.endsWith(".toml") ? "Codex" : "Custom", resolve(path)]);
  } else {
    candidates = [...(options.global === false ? [] : globalCandidates(home)), ...projectCandidates(project)];
  }
  const present = [];
  for (const candidate of candidates) if (await exists(candidate[1])) present.push(candidate);
  const inspected = await Promise.all(present.map((candidate) => inspectConfig(candidate, { home, project })));
  const configs = inspected.map(({ config }) => config);
  const findings = inspected.flatMap(({ findings }) => findings);
  addDriftFindings(configs, findings);
  const severityOrder = { high: 0, medium: 1, info: 2 };
  findings.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    safety: "Static read-only inspection. No MCP server was started. Credential values were redacted before report generation.",
    summary: {
      configs: configs.length,
      servers: configs.reduce((total, config) => total + config.servers.length, 0),
      findings: findings.length
    },
    configs,
    findings
  };
}

function escapeCell(value) {
  return escapeMarkdown(value).replaceAll("|", "\\|").replaceAll("\n", " ");
}

function escapeMarkdown(value) {
  return String(value ?? "-")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("`", "&#96;")
    .replaceAll("[", "&#91;")
    .replaceAll("]", "&#93;")
    .replaceAll("(", "&#40;")
    .replaceAll(")", "&#41;");
}

export function formatMarkdown(report) {
  const lines = [
    "# MCP Safe Share report",
    "",
    `> ${report.safety}`,
    "",
    `Generated: ${report.generatedAt}`,
    "",
    `Found **${report.summary.servers} servers** in **${report.summary.configs} configuration files**, with **${report.summary.findings} findings**.`,
    "",
    "## Findings",
    ""
  ];
  if (!report.findings.length) lines.push("No configuration issues detected.");
  else for (const finding of report.findings) lines.push(`- **${escapeMarkdown(finding.severity.toUpperCase())} · ${escapeMarkdown(finding.code)}**${finding.server ? ` · ${escapeMarkdown(finding.server)}` : ""}: ${escapeMarkdown(finding.message)} (${escapeMarkdown(finding.source)})`);
  lines.push("", "## Configurations", "");
  for (const config of report.configs) {
    lines.push(`### ${escapeMarkdown(config.client)} · ${escapeMarkdown(config.source)}`, "", "| Server | Transport | Command / URL | Redacted values |", "|---|---|---|---|");
    for (const server of config.servers) {
      const transport = server.url ? "remote" : "stdio";
      const target = server.url ?? [server.command, ...server.args].filter(Boolean).join(" ");
      const envKeys = Object.keys(server.env).map((key) => `${key}=${server.env[key]}`).join(", ") || "-";
      lines.push(`| ${escapeCell(server.name)} | ${transport} | ${escapeCell(target)} | ${escapeCell(envKeys)} |`);
    }
    if (!config.servers.length) lines.push("| _No MCP servers found_ | - | - | - |");
    lines.push("");
  }
  lines.push("## Safety notes", "", "- Static inspection only: configured commands were not executed.", "- Secret-like values and all environment/header values were removed.", "- Review any generated report before posting it publicly.", "");
  return `${lines.join("\n")}\n`;
}
