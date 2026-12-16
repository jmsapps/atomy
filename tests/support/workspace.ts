import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface TempWorkspace {
  readonly root: string;
  dispose(): Promise<void>;
}

export async function createTempWorkspace(label: string): Promise<TempWorkspace> {
  const root = await mkdtemp(join(tmpdir(), `atomy-${label}-`));
  return {
    root,
    async dispose() {
      await rm(root, { recursive: true, force: true });
    },
  };
}
