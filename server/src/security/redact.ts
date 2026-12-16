/**
 * Secret redaction, applied to every piece of repo/ticket/command text before it leaves the machine in a prompt.
 *
 * Pattern-based, so it is best-effort: it catches well-known token formats and obvious assignments.
 * Denied files (.env, keys) are never read in the first place; this is the second line of defence.
 */

export const REDACTED = "[REDACTED]";

interface Rule {
  name: string;
  pattern: RegExp;
  replace: (match: string, ...groups: string[]) => string;
}

const whole = () => REDACTED;

const RULES: readonly Rule[] = [
  {
    name: "private_key_block",
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replace: whole,
  },
  { name: "anthropic_key", pattern: /\bsk-ant-[A-Za-z0-9_-]{10,}/g, replace: whole },
  { name: "openai_style_key", pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/g, replace: whole },
  { name: "aws_access_key_id", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replace: whole },
  { name: "github_token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, replace: whole },
  { name: "slack_token", pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, replace: whole },
  { name: "jwt", pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, replace: whole },
  {
    // apiKey: "abcd1234…" / password = 'hunter22…' (quoted literal values only, so code like `token = getToken()` survives)
    name: "quoted_secret_assignment",
    pattern: /\b(\w*(?:api[_-]?key|secret|token|passw(?:or)?d)\w*)(["']?\s*[:=]\s*)(["'`])([^"'`\s]{8,})\3/gi,
    replace: (_m, name, sep, quote) => `${name}${sep}${quote}${REDACTED}${quote}`,
  },
  {
    // DB_PASSWORD=hunter22… / export API_TOKEN=… in env-style lines
    name: "env_secret_assignment",
    pattern: /^(\s*(?:export\s+)?[A-Z0-9_]*(?:API_?KEY|SECRET|TOKEN|PASSW(?:OR)?D)[A-Z0-9_]*\s*=\s*)(\S{8,})$/gm,
    replace: (_m, prefix) => `${prefix}${REDACTED}`,
  },
  {
    // postgres://user:password@host
    name: "url_credentials",
    pattern: /\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)([^\s@/]{3,})(@)/gi,
    replace: (_m, before, _pw, at) => `${before}${REDACTED}${at}`,
  },
];

export interface RedactionResult {
  text: string;
  /** Number of redactions per rule name; empty if nothing was redacted. */
  counts: Record<string, number>;
}

export function redactSecrets(input: string): RedactionResult {
  const counts: Record<string, number> = {};
  let text = input;
  for (const rule of RULES) {
    text = text.replace(rule.pattern, (match: string, ...rest: unknown[]) => {
      counts[rule.name] = (counts[rule.name] ?? 0) + 1;
      // String.replace passes the capture groups, then the numeric offset, then the whole string.
      const offsetIndex = rest.findIndex((arg) => typeof arg === "number");
      const groups = rest.slice(0, offsetIndex).map((g) => (typeof g === "string" ? g : ""));
      return rule.replace(match, ...groups);
    });
  }
  return { text, counts };
}
