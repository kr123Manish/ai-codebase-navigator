/**
 * Pure helpers for publishing a finished run as a pull request. No I/O, so every rule here is unit-tested.
 */

export interface GitHubRepo {
  owner: string;
  repo: string;
}

/** Owner and repository from a GitHub remote URL (https or ssh), or null for any other host. */
export function parseGitHubRemote(url: string): GitHubRepo | null {
  const match =
    /^https:\/\/(?:[^@/]+@)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(url.trim()) ??
    /^(?:ssh:\/\/)?git@github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(url.trim());
  if (!match?.[1] || !match[2]) return null;
  return { owner: match[1], repo: match[2] };
}

/** Removes control characters (except newlines and tabs) from untrusted text before it goes into git or a URL. */
export function cleanText(text: string): string {
  return text.replace(/[^\P{Cc}\n\t]/gu, "").trim();
}

/** First non-empty line of the ticket, as a commit and PR title. */
export function titleFromTicket(ticket: string): string {
  const line = cleanText(ticket).split("\n").find((l) => l.trim() !== "") ?? "Change from AI Codebase Navigator";
  return line.trim().replace(/^#+\s*/, "").slice(0, 100);
}

/** Keeps the link under the length browsers and GitHub accept. */
const MAX_BODY_CHARS = 5_000;

/** GitHub's "Open a pull request" page with title and description filled in. The developer still clicks Create. */
export function compareUrl(repo: GitHubRepo, base: string, head: string, title: string, body: string): string {
  const trimmed = body.length > MAX_BODY_CHARS ? `${body.slice(0, MAX_BODY_CHARS)}\n\n[…shortened; see the run report]` : body;
  const query = new URLSearchParams({ expand: "1", title, body: trimmed });
  const path = [repo.owner, repo.repo].map(encodeURIComponent).join("/");
  return `https://github.com/${path}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}?${query}`;
}
