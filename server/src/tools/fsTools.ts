import { open, readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { WorkspaceGuard } from "./workspaceGuard.js";

export interface FsToolsLimits {
  /** Bytes returned by readFile before truncation. */
  maxReadBytes: number;
  /** Entries returned by listFiles before truncation. */
  maxListEntries: number;
  /** Matches returned by searchText before truncation. */
  maxSearchMatches: number;
  /** Files larger than this are skipped by searchText. */
  maxSearchFileBytes: number;
  /** Matching lines longer than this are cut. */
  maxMatchLineChars: number;
}

export const DEFAULT_FS_LIMITS: FsToolsLimits = {
  maxReadBytes: 100_000,
  maxListEntries: 2_000,
  maxSearchMatches: 200,
  maxSearchFileBytes: 1_000_000,
  maxMatchLineChars: 300,
};

export interface ListEntry {
  path: string; // workspace-relative, forward slashes
  type: "file" | "dir";
}

export interface ListResult {
  entries: ListEntry[];
  truncated: boolean;
}

export interface ReadResult {
  path: string;
  content: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  /** True if the file was larger than maxReadBytes and only its beginning was read. */
  truncated: boolean;
}

export interface SearchMatch {
  path: string;
  line: number;
  text: string;
}

export interface SearchResult {
  matches: SearchMatch[];
  truncated: boolean;
  filesSearched: number;
}

export class BinaryFileError extends Error {
  override readonly name = "BinaryFileError";
  constructor(readonly filePath: string) {
    super(`refusing to read binary file: ${filePath}`);
  }
}

export class NotAFileError extends Error {
  override readonly name = "NotAFileError";
  constructor(readonly filePath: string) {
    super(`not a regular file: ${filePath}`);
  }
}

/**
 * Read-only exploration tools for the LLM. Every path goes through WorkspaceGuard.
 *
 * Deliberate limits:
 * - Denied paths (.env, .git, node_modules, …) are invisible in listings and search, not just unreadable.
 * - Symlinks are not followed while walking; reading one by name still goes through the guard's realpath check.
 * - Search is a literal substring match, never a regex: a regex from an LLM could be catastrophically slow (ReDoS).
 */
export class FsTools {
  private readonly limits: FsToolsLimits;

  constructor(
    private readonly guard: WorkspaceGuard,
    limits: Partial<FsToolsLimits> = {},
  ) {
    this.limits = { ...DEFAULT_FS_LIMITS, ...limits };
  }

  async listFiles(dir = ".", options: { maxDepth?: number } = {}): Promise<ListResult> {
    const maxDepth = options.maxDepth ?? 3;
    const start = await this.guard.resolveExisting(dir);
    if (!(await stat(start)).isDirectory()) throw new NotAFileError(dir);

    const entries: ListEntry[] = [];
    let truncated = false;
    for await (const entry of this.walk(start, maxDepth)) {
      if (entries.length >= this.limits.maxListEntries) {
        truncated = true;
        break;
      }
      entries.push({ path: this.guard.toRelative(entry.absolute), type: entry.type });
    }
    return { entries, truncated };
  }

  /** Reads a text file. Lines are 1-based and inclusive; omit them to read the whole file (up to the byte cap). */
  async readFile(filePath: string, range: { startLine?: number; endLine?: number } = {}): Promise<ReadResult> {
    const real = await this.guard.resolveExisting(filePath);
    const info = await stat(real);
    if (!info.isFile()) throw new NotAFileError(filePath);

    const { buffer, truncated } = await readHead(real, this.limits.maxReadBytes);
    if (looksBinary(buffer)) throw new BinaryFileError(filePath);

    const lines = splitLines(buffer.toString("utf8"));
    const totalLines = lines.length;
    const startLine = clamp(range.startLine ?? 1, 1, Math.max(totalLines, 1));
    const endLine = clamp(range.endLine ?? totalLines, startLine, Math.max(totalLines, 1));
    return {
      path: this.guard.toRelative(real),
      content: lines.slice(startLine - 1, endLine).join("\n"),
      startLine,
      endLine,
      totalLines,
      truncated,
    };
  }

  /** Case-insensitive literal search across text files under `dir`. */
  async searchText(query: string, options: { dir?: string; maxDepth?: number } = {}): Promise<SearchResult> {
    const needle = query.trim().toLowerCase();
    if (needle.length < 2 || needle.length > 200) {
      throw new RangeError("search query must be 2-200 characters");
    }
    const start = await this.guard.resolveExisting(options.dir ?? ".");
    const matches: SearchMatch[] = [];
    let filesSearched = 0;

    for await (const entry of this.walk(start, options.maxDepth ?? 20)) {
      if (entry.type !== "file") continue;
      const info = await stat(entry.absolute);
      if (info.size > this.limits.maxSearchFileBytes) continue;
      const { buffer } = await readHead(entry.absolute, this.limits.maxSearchFileBytes);
      if (looksBinary(buffer)) continue;
      filesSearched++;

      const lines = splitLines(buffer.toString("utf8"));
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? "";
        if (!line.toLowerCase().includes(needle)) continue;
        if (matches.length >= this.limits.maxSearchMatches) {
          return { matches, truncated: true, filesSearched };
        }
        matches.push({
          path: this.guard.toRelative(entry.absolute),
          line: i + 1,
          text: line.trim().slice(0, this.limits.maxMatchLineChars),
        });
      }
    }
    return { matches, truncated: false, filesSearched };
  }

  /** Depth-first, sorted, skips denied paths and symlinks. Depth 1 = direct children only. */
  private async *walk(
    dirAbsolute: string,
    depthLeft: number,
  ): AsyncGenerator<{ absolute: string; type: "file" | "dir" }> {
    if (depthLeft <= 0) return;
    const dirents = await readdir(dirAbsolute, { withFileTypes: true });
    dirents.sort((a, b) => a.name.localeCompare(b.name));
    for (const d of dirents) {
      const absolute = path.join(dirAbsolute, d.name);
      if (this.guard.isDenied(this.guard.toRelative(absolute))) continue;
      if (d.isSymbolicLink()) continue;
      if (d.isDirectory()) {
        yield { absolute, type: "dir" };
        yield* this.walk(absolute, depthLeft - 1);
      } else if (d.isFile()) {
        yield { absolute, type: "file" };
      }
    }
  }
}

async function readHead(file: string, maxBytes: number): Promise<{ buffer: Buffer; truncated: boolean }> {
  const handle = await open(file, "r");
  try {
    const size = (await handle.stat()).size;
    const length = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, 0);
    return { buffer, truncated: size > maxBytes };
  } finally {
    await handle.close();
  }
}

/** Same heuristic git uses: a NUL byte in the first 8000 bytes means binary. */
function looksBinary(buffer: Buffer): boolean {
  return buffer.subarray(0, 8000).includes(0);
}

function splitLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines.at(-1) === "") lines.pop(); // trailing newline is not an extra line
  return lines;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(Math.max(Math.trunc(n), min), max);
}
