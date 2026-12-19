import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SAFE_ID = /^[0-9a-zA-Z._-]{1,80}$/;

/**
 * STORE-02 / STORE-03: approved images live on disk under generated safe names.
 * An incoming image is staged and verified first; only a committed transaction
 * moves it into place, and an interrupted one leaves nothing behind.
 */
export class AssetVault {
  readonly #root: string;
  readonly #staging: string;

  constructor(root: string) {
    this.#root = join(root, "assets");
    this.#staging = join(root, "staging");
    mkdirSync(this.#root, { recursive: true });
  }

  path(assetId: string): string {
    if (!SAFE_ID.test(assetId)) throw new Error(`unsafe asset id ${assetId}`);
    return join(this.#root, `${assetId}.png`);
  }

  read(assetId: string): Buffer | null {
    const file = this.path(assetId);
    return existsSync(file) ? readFileSync(file) : null;
  }

  has(assetId: string): boolean {
    return existsSync(this.path(assetId));
  }

  /** IMP-01: an image that does not match its declared digest never lands. */
  stage(assetId: string, bytes: Buffer, sha256: string): void {
    if (!SAFE_ID.test(assetId)) throw new Error(`unsafe asset id ${assetId}`);
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== sha256) {
      throw new Error(`image ${assetId} does not match its declared checksum`);
    }
    mkdirSync(this.#staging, { recursive: true });
    writeFileSync(join(this.#staging, `${assetId}.png`), bytes);
  }

  /** Nothing staged survives a failure, and nothing staged is visible before one. */
  discardStaged(): void {
    rmSync(this.#staging, { recursive: true, force: true });
  }

  commitStaged(): readonly string[] {
    if (!existsSync(this.#staging)) return [];
    const moved: string[] = [];
    for (const name of readdirSync(this.#staging)) {
      renameSync(join(this.#staging, name), join(this.#root, name));
      moved.push(name.replace(/\.png$/, ""));
    }
    this.discardStaged();
    return moved;
  }

  /**
   * STORE-03: a restart must not inherit a half-finished import, and cleanup must
   * keep every image a retained snapshot or run still points at.
   */
  recover(): void {
    this.discardStaged();
  }

  sweep(referenced: ReadonlySet<string>): readonly string[] {
    const removed: string[] = [];
    for (const name of readdirSync(this.#root)) {
      const assetId = name.replace(/\.png$/, "");
      if (referenced.has(assetId)) continue;
      rmSync(join(this.#root, name), { force: true });
      removed.push(assetId);
    }
    return removed;
  }
}
