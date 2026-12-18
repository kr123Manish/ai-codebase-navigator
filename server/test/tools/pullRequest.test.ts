import { describe, expect, it } from "vitest";
import { cleanText, compareUrl, parseGitHubRemote, titleFromTicket } from "../../src/tools/pullRequest.js";

describe("parseGitHubRemote", () => {
  it.each([
    "https://github.com/kr123Manish/PeerToPeer_API.git",
    "https://github.com/kr123Manish/PeerToPeer_API",
    "https://user@github.com/kr123Manish/PeerToPeer_API.git",
    "git@github.com:kr123Manish/PeerToPeer_API.git",
    "ssh://git@github.com/kr123Manish/PeerToPeer_API",
  ])("reads %s", (url) => {
    expect(parseGitHubRemote(url)).toEqual({ owner: "kr123Manish", repo: "PeerToPeer_API" });
  });

  it.each([
    "https://gitlab.com/a/b.git",
    "https://github.com.evil.example/a/b.git",
    "https://evil.example/github.com/a/b",
    "file:///C:/repos/x",
    "C:/repos/x",
    "https://github.com/a/b/c",
  ])("returns null for %s", (url) => {
    expect(parseGitHubRemote(url)).toBeNull();
  });
});

describe("pull request text", () => {
  it("takes the ticket's first line as the title, without markdown heading marks", () => {
    expect(titleFromTicket("\n# INV-42: Fetch one invoice\n\nDetails")).toBe("INV-42: Fetch one invoice");
  });

  it("removes control characters from untrusted text", () => {
    expect(cleanText("a\u0000b\u001b[31mc\nd\te")).toBe("ab[31mc\nd\te");
  });

  it("builds GitHub's compare page with the text encoded", () => {
    const url = new URL(compareUrl({ owner: "o", repo: "r" }, "main", "navigator/abc", "Fix & test", "line 1\nline 2"));
    expect(url.origin + url.pathname).toBe("https://github.com/o/r/compare/main...navigator%2Fabc");
    expect(url.searchParams.get("title")).toBe("Fix & test");
    expect(url.searchParams.get("body")).toBe("line 1\nline 2");
    expect(url.searchParams.get("expand")).toBe("1");
  });

  it("shortens very long descriptions", () => {
    const url = new URL(compareUrl({ owner: "o", repo: "r" }, "main", "b", "t", "x".repeat(20_000)));
    expect(url.searchParams.get("body")?.length).toBeLessThan(5_100);
  });
});
