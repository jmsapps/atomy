import { execFile, type ChildProcess } from "node:child_process";
import { AuthenticationRefused, SecretStoreUnavailable, type VaultStatus } from "./secret-store.js";

const SECURITY = "/usr/bin/security";
const OSASCRIPT = "/usr/bin/osascript";
const SERVICE = "Atomy vault";
const ACCOUNT = "vault-key";
const ITEM_NOT_FOUND = 44;
const UNLOCKED = 1;
const AUTHENTICATION_SECONDS = 120;

const LOCKED: VaultStatus = {
  state: "locked",
  reason: "Your Mac’s login keychain is locked, and it holds the key to your saved values.",
};
const UNREACHABLE: VaultStatus = {
  state: "unavailable",
  reason:
    "Atomy can’t reach your Mac’s login keychain, which protects saved values. Open Keychain Access, check that the login keychain is listed, then check again.",
};

const KEYCHAIN_STATUS = `
ObjC.import("Security");
function run([path, unlock]) {
  const keychain = Ref();
  $.SecKeychainOpen(path, keychain);
  if (unlock === "unlock") $.SecKeychainUnlock(keychain[0], 0, null, false);
  const status = Ref("unsigned int");
  const problem = $.SecKeychainGetStatus(keychain[0], status);
  return JSON.stringify({ problem, status: status[0] });
}`;

const AUTHENTICATE = `
ObjC.import("LocalAuthentication");
function run([purpose, seconds]) {
  const DEVICE_OWNER = 2;
  const context = $.LAContext.alloc.init;
  const unavailable = Ref();
  if (!context.canEvaluatePolicyError(DEVICE_OWNER, unavailable)) return "unavailable";
  let answer = null;
  context.evaluatePolicyLocalizedReasonReply(DEVICE_OWNER, $(purpose), (accepted) => {
    answer = accepted ? "accepted" : "refused";
  });
  const deadline = Date.now() + Number(seconds) * 1000;
  while (answer === null && Date.now() < deadline) {
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.05));
  }
  if (answer === null) context.invalidate;
  return answer ?? "refused";
}`;

interface Finished {
  readonly code: number;
  readonly output: string;
}
export class MacSecurity {
  readonly authenticates = true;
  readonly #keychain: string;
  readonly #children = new Set<ChildProcess>();

  constructor(keychain: string) {
    this.#keychain = keychain;
  }

  status(): Promise<VaultStatus> {
    return this.#keychainStatus("read");
  }

  unlock(): Promise<VaultStatus> {
    return this.#keychainStatus("unlock");
  }

  async readKey(): Promise<Buffer | null> {
    const { code, output } = await this.#run(SECURITY, [
      "find-generic-password", "-a", ACCOUNT, "-s", SERVICE, "-w", this.#keychain,
    ]);
    if (code === 0) return Buffer.from(output.trim(), "base64");
    if (code === ITEM_NOT_FOUND) return null;
    throw new SecretStoreUnavailable("Your Mac’s keychain didn’t give Atomy the key to your saved values. Try again.");
  }

  async addKey(key: Buffer): Promise<void> {
    const keychain = this.#keychain.replace(/["\\]/g, "\\$&");
    const command = `add-generic-password -a ${ACCOUNT} -s "${SERVICE}" -w "${key.toString("base64")}" "${keychain}"\n`;
    await this.#run(SECURITY, ["-i"], command);
  }

  async authenticate(purpose: string): Promise<void> {
    const { code, output } = await this.#run(OSASCRIPT, [
      "-l", "JavaScript", "-e", AUTHENTICATE, purpose, String(AUTHENTICATION_SECONDS),
    ]);
    const answer = output.trim();
    if (code === 0 && answer === "accepted") return;
    if (answer === "unavailable") {
      throw new AuthenticationRefused(
        "macOS can’t authenticate you right now. Check that your Mac account has a password, then try again.",
      );
    }
    throw new AuthenticationRefused();
  }

  close(): void {
    for (const child of this.#children) child.kill();
  }

  async #keychainStatus(mode: "read" | "unlock"): Promise<VaultStatus> {
    const { code, output } = await this.#run(OSASCRIPT, [
      "-l", "JavaScript", "-e", KEYCHAIN_STATUS, this.#keychain, mode,
    ]);
    if (code !== 0) return UNREACHABLE;
    const { problem, status } = JSON.parse(output) as { problem: number; status: number };
    if (problem !== 0) return UNREACHABLE;
    return (status & UNLOCKED) === UNLOCKED ? { state: "ready", reason: null } : LOCKED;
  }

  #run(tool: string, args: readonly string[], input = ""): Promise<Finished> {
    return new Promise((resolve) => {
      const child = execFile(tool, args, (failure, stdout) => {
        this.#children.delete(child);
        const code = failure === null ? 0 : typeof failure.code === "number" ? failure.code : -1;
        resolve({ code, output: stdout });
      });
      this.#children.add(child);
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(input);
    });
  }
}
