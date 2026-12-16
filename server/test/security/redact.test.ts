import { describe, expect, it } from "vitest";
import { REDACTED, redactSecrets } from "../../src/security/redact.js";

describe("redactSecrets", () => {
  it.each([
    ["anthropic key", "key: sk-ant-api03-abcdefghijklmnopqrstuv", "anthropic_key"],
    ["aws key id", "id AKIAIOSFODNN7EXAMPLE here", "aws_access_key_id"],
    ["github token", "ghp_abcdefghijklmnopqrstuvwxyz0123456789", "github_token"],
    ["slack token", "xoxb-1234567890-abcdefghij", "slack_token"],
    ["jwt", "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U", "jwt"],
  ])("redacts %s", (_label, input, rule) => {
    const { text, counts } = redactSecrets(input);
    expect(text).toContain(REDACTED);
    expect(counts[rule]).toBe(1);
  });

  it("redacts a private key block entirely", () => {
    const key = "-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nabc\n-----END RSA PRIVATE KEY-----";
    expect(redactSecrets(`a\n${key}\nb`).text).toBe(`a\n${REDACTED}\nb`);
  });

  it("redacts quoted secret assignments but keeps the name", () => {
    expect(redactSecrets(`const apiKey = "abcd1234efgh5678";`).text).toBe(`const apiKey = "${REDACTED}";`);
    expect(redactSecrets(`{ "password": "correct-horse-battery" }`).text).toBe(`{ "password": "${REDACTED}" }`);
  });

  it("redacts env-style lines", () => {
    expect(redactSecrets("DB_PASSWORD=hunter2hunter2\nPORT=3000").text).toBe(`DB_PASSWORD=${REDACTED}\nPORT=3000`);
  });

  it("redacts passwords inside connection URLs", () => {
    expect(redactSecrets("postgres://app:s3cretpw@db:5432/x").text).toBe(`postgres://app:${REDACTED}@db:5432/x`);
  });

  it("leaves ordinary code alone", () => {
    const code = [
      "const token = getToken();",
      "export function validatePassword(password: string) {",
      "const tokenizer = new Tokenizer();",
      "const url = 'https://example.com/api';",
      "PORT=3000",
    ].join("\n");
    const { text, counts } = redactSecrets(code);
    expect(text).toBe(code);
    expect(counts).toEqual({});
  });
});
