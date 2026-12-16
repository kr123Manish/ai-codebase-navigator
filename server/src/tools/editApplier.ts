import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { WorkspaceViolationError, type WorkspaceGuard } from "./workspaceGuard.js";

const editPath = z.string().trim().min(1).max(300);

/** Edits are data proposed by the LLM (D-003). Search text must match the file exactly once. */
export const EditSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("replace"),
    path: editPath,
    search: z.string().min(1).max(20_000).describe("Exact text currently in the file; must occur exactly once"),
    replace: z.string().max(50_000),
  }),
  z.strictObject({
    kind: z.literal("create"),
    path: editPath,
    content: z.string().max(100_000),
  }),
]);
export type Edit = z.infer<typeof EditSchema>;

export interface ApprovedChange {
  path: string; // workspace-relative, as normalised by planValidator
  action: "modify" | "create";
}

export interface PreparedWrite {
  relative: string;
  absolute: string;
  content: string;
  created: boolean;
}

export type PrepareResult = { ok: true; writes: PreparedWrite[]; untouched: string[] } | { ok: false; errors: string[] };

const MAX_EXISTING_FILE_BYTES = 1_000_000;

/**
 * Validates all edits against the approved plan and computes the new file contents, without writing anything.
 * Either every edit is valid and `applyWrites` can write them all, or nothing is written.
 */
export async function prepareEdits(
  edits: readonly Edit[],
  options: { guard: WorkspaceGuard; approved: readonly ApprovedChange[] },
): Promise<PrepareResult> {
  const { guard } = options;
  const approved = new Map(options.approved.map((c) => [c.path.toLowerCase(), c]));
  const pending = new Map<string, PreparedWrite>(); // key: lower-case relative path
  const errors: string[] = [];

  for (const [i, edit] of edits.entries()) {
    const label = `edit ${i + 1} (${edit.kind} ${edit.path})`;
    let absolute: string;
    try {
      absolute = await guard.resolveForWrite(edit.path);
    } catch (err) {
      if (err instanceof WorkspaceViolationError) {
        errors.push(`${label}: path not allowed (${err.reason})`);
        continue;
      }
      throw err;
    }
    const relative = guard.toRelative(absolute);
    const key = relative.toLowerCase();
    const scope = approved.get(key);
    if (!scope) {
      errors.push(`${label}: "${relative}" is not in the approved plan; only these files may change: ${[...approved.values()].map((c) => c.path).join(", ")}`);
      continue;
    }

    const current = pending.get(key);
    if (edit.kind === "create") {
      if (scope.action !== "create") {
        errors.push(`${label}: the plan says "${relative}" is modified, not created; use a replace edit`);
      } else if (current || (await exists(absolute))) {
        errors.push(`${label}: "${relative}" already exists`);
      } else {
        pending.set(key, { relative, absolute, content: edit.content, created: true });
      }
      continue;
    }

    // replace
    let content: string;
    if (current) {
      content = current.content;
    } else if (scope.action === "create") {
      errors.push(`${label}: "${relative}" must be created with a create edit first`);
      continue;
    } else {
      const loaded = await loadExisting(absolute);
      if (typeof loaded !== "string") {
        errors.push(`${label}: ${loaded.error}`);
        continue;
      }
      content = loaded;
    }
    const replaced = replaceOnce(content, edit.search, edit.replace);
    if (typeof replaced !== "string") {
      errors.push(`${label}: ${replaced.error}`);
      continue;
    }
    pending.set(key, { relative, absolute, content: replaced, created: current?.created ?? false });
  }

  if (errors.length > 0) return { ok: false, errors };
  const touched = new Set(pending.keys());
  const untouched = options.approved.filter((c) => !touched.has(c.path.toLowerCase())).map((c) => c.path);
  return { ok: true, writes: [...pending.values()], untouched };
}

export async function applyWrites(writes: readonly PreparedWrite[]): Promise<void> {
  for (const w of writes) {
    await mkdir(path.dirname(w.absolute), { recursive: true });
    await writeFile(w.absolute, w.content, "utf8");
  }
}

/** Exact single replacement. Tolerates CRLF files when the model wrote LF (common on Windows). */
function replaceOnce(content: string, search: string, replacement: string): string | { error: string } {
  const attempt = (s: string, r: string): string | { error: string } | undefined => {
    const count = content.split(s).length - 1;
    if (count === 1) return content.replace(s, () => r);
    if (count > 1) return { error: `search text matches ${count} times; include more surrounding lines so it is unique` };
    return undefined;
  };
  const direct = attempt(search, replacement);
  if (direct !== undefined) return direct;
  if (content.includes("\r\n") && !search.includes("\r\n")) {
    const crlf = attempt(search.replace(/\n/g, "\r\n"), replacement.replace(/\n/g, "\r\n"));
    if (crlf !== undefined) return crlf;
  }
  return { error: "search text not found; copy it exactly from the current file (read_file it again if unsure)" };
}

async function loadExisting(absolute: string): Promise<string | { error: string }> {
  let info;
  try {
    info = await stat(absolute);
  } catch {
    return { error: "file does not exist" };
  }
  if (!info.isFile()) return { error: "not a regular file" };
  if (info.size > MAX_EXISTING_FILE_BYTES) return { error: "file too large to edit safely" };
  return readFile(absolute, "utf8");
}

async function exists(p: string): Promise<boolean> {
  return stat(p).then(
    () => true,
    () => false,
  );
}
