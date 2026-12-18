import { rename } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

/** Windows reports these while another program (antivirus, indexer, editor) briefly holds the target file open. */
const TRANSIENT_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const RETRY_DELAYS_MS = [10, 20, 40, 80, 160, 320, 640, 1000];

export interface RenameRetryOptions {
  delaysMs?: readonly number[];
  /** Replaceable in tests. */
  renameFn?: (from: string, to: string) => Promise<void>;
}

/** Renames a file, retrying "file in use" errors with growing delays. The last error is thrown if it never succeeds. */
export async function renameWithRetry(from: string, to: string, options: RenameRetryOptions = {}): Promise<void> {
  const renameFn = options.renameFn ?? rename;
  for (const delay of options.delaysMs ?? RETRY_DELAYS_MS) {
    try {
      return await renameFn(from, to);
    } catch (err) {
      if (!TRANSIENT_CODES.has((err as NodeJS.ErrnoException).code ?? "")) throw err;
      await sleep(delay);
    }
  }
  await renameFn(from, to);
}
