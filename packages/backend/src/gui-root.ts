import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Locate the built editor assets. Packaged installs keep them beside the server;
 * a workspace checkout uses the GUI package's build output. Both are local files —
 * the editor never fetches an asset from a network.
 */
export function resolveGuiRoot(from = dirname(fileURLToPath(import.meta.url))): string {
  const candidates = [
    join(from, "gui"),
    join(from, "..", "gui"),
    resolve(from, "..", "..", "gui", "dist"),
    resolve(from, "..", "..", "..", "gui", "dist"),
  ];
  const found = candidates.find((candidate) => existsSync(join(candidate, "index.html")));
  if (found === undefined) {
    throw new Error(
      `the built editor assets were not found; looked in:\n  ${candidates.join("\n  ")}`,
    );
  }
  return found;
}
