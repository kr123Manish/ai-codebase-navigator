import { realpath, stat } from "node:fs/promises";
import path from "node:path";

export type ViolationReason = "invalid_path" | "outside_workspace" | "denied_path" | "not_found";

/** Thrown whenever a requested path is not allowed. Callers must not catch-and-continue. */
export class WorkspaceViolationError extends Error {
  override readonly name = "WorkspaceViolationError";
  constructor(
    readonly reason: ViolationReason,
    readonly requestedPath: string,
    detail: string,
  ) {
    super(`${reason}: ${detail} (requested: ${JSON.stringify(requestedPath)})`);
  }
}

/** Any path segment equal to one of these (case-insensitive) is denied. */
const DENIED_SEGMENTS = new Set([".git", "node_modules", ".navigator", ".ssh", ".aws", ".gnupg"]);

/** File names that commonly hold secrets or credentials (tested case-insensitively against the base name). */
const DENIED_FILE_PATTERNS: readonly RegExp[] = [
  /^\.env(\..*)?$/, // .env, .env.local, .env.production, .env.example (all denied: we never guess which are safe)
  /\.(pem|key|p12|pfx|crt|cer|der|jks|keystore|kdbx)$/,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/,
  /^\.(npmrc|netrc|pypirc)$/,
  /^credentials(\.json)?$/,
];

/**
 * Single choke point for every file access the product makes in a target repository.
 *
 * Paths come from the LLM or from users and are untrusted. The guard accepts only paths relative to the
 * workspace root, resolves symlinks, and rejects anything that ends up outside the root or matches the
 * deny-list. It returns absolute real paths; callers should use those and nothing else.
 */
export class WorkspaceGuard {
  private constructor(readonly root: string) {}

  /** `root` must be an existing directory; it is resolved to its real path once, up front. */
  static async create(root: string): Promise<WorkspaceGuard> {
    const real = await realpath(path.resolve(root));
    if (!(await stat(real)).isDirectory()) {
      throw new WorkspaceViolationError("invalid_path", root, "workspace root is not a directory");
    }
    return new WorkspaceGuard(real);
  }

  /** Resolves a path that must already exist (reads, listing, search). */
  async resolveExisting(requested: string): Promise<string> {
    const lexical = this.resolveLexically(requested);
    let real: string;
    try {
      real = await realpath(lexical);
    } catch (err) {
      if (isNodeError(err) && err.code === "ENOENT") {
        throw new WorkspaceViolationError("not_found", requested, "path does not exist");
      }
      throw err;
    }
    this.assertAllowed(requested, real, "resolved (after symlinks)");
    return real;
  }

  /**
   * Resolves a path that may not exist yet (writes). The nearest existing ancestor is resolved through
   * symlinks, so a symlinked directory cannot redirect a new file outside the workspace.
   */
  async resolveForWrite(requested: string): Promise<string> {
    const lexical = this.resolveLexically(requested);
    try {
      const real = await realpath(lexical);
      this.assertAllowed(requested, real, "resolved (after symlinks)");
      return real;
    } catch (err) {
      if (!(isNodeError(err) && err.code === "ENOENT")) throw err;
    }

    const missing: string[] = [];
    let current = lexical;
    for (;;) {
      try {
        const realAncestor = await realpath(current);
        this.assertAllowed(requested, realAncestor, "nearest existing ancestor");
        const target = path.join(realAncestor, ...missing);
        this.assertAllowed(requested, target, "write target");
        return target;
      } catch (err) {
        if (!(isNodeError(err) && err.code === "ENOENT")) throw err;
        missing.unshift(path.basename(current));
        const parent = path.dirname(current);
        if (parent === current) throw new WorkspaceViolationError("not_found", requested, "no existing ancestor");
        current = parent;
      }
    }
  }

  /** Workspace-relative path with forward slashes, for prompts and reports. */
  toRelative(absolute: string): string {
    return path.relative(this.root, absolute).split(path.sep).join("/");
  }

  /** True if a workspace-relative path matches the deny-list. */
  isDenied(relativePath: string): boolean {
    const segments = relativePath
      .split(/[\\/]+/)
      .filter((s) => s !== "" && s !== ".")
      .map((s) => s.toLowerCase());
    if (segments.some((s) => DENIED_SEGMENTS.has(s))) return true;
    const base = segments.at(-1);
    return base !== undefined && DENIED_FILE_PATTERNS.some((re) => re.test(base));
  }

  private resolveLexically(requested: string): string {
    if (typeof requested !== "string" || requested.trim() === "") {
      throw new WorkspaceViolationError("invalid_path", String(requested), "empty path");
    }
    if (requested.includes("\0")) {
      throw new WorkspaceViolationError("invalid_path", requested, "NUL byte in path");
    }
    // Absolute, UNC and drive-relative ("C:foo") paths are refused outright; only workspace-relative paths are accepted.
    if (path.isAbsolute(requested) || path.win32.isAbsolute(requested) || /^[a-zA-Z]:/.test(requested)) {
      throw new WorkspaceViolationError("invalid_path", requested, "absolute paths are not accepted");
    }
    // "\\" is a separator on Windows but a legal file-name character on Linux. Treat it as a separator everywhere, so a
    // path means the same thing, and is checked the same way, on every system.
    const lexical = path.resolve(this.root, requested.replaceAll("\\", "/"));
    this.assertAllowed(requested, lexical, "requested");
    return lexical;
  }

  private assertAllowed(requested: string, absolute: string, stage: string): void {
    const rel = path.relative(this.root, absolute);
    const outside = rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
    if (outside) {
      throw new WorkspaceViolationError("outside_workspace", requested, `${stage} path escapes the workspace`);
    }
    if (this.isDenied(rel) || this.isDenied(requested)) {
      throw new WorkspaceViolationError("denied_path", requested, `${stage} path matches the deny-list`);
    }
  }
}

function isNodeError(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && "code" in err;
}
