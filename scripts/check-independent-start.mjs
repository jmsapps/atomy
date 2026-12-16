/**
 * Proves each practice application starts and serves on its own, with the other
 * project not running. Run it with no practice servers started:
 *
 *   node scripts/check-independent-start.mjs
 */
import { spawn } from "node:child_process";
import { createConnection } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

const ROUTES = ["/login", "/dashboard", "/customers", "/fixtures"];

function listening(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

async function waitForReady(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await listening(port)) return true;
    await delay(200);
  }
  return false;
}

async function probe(baseUrl) {
  const results = [];
  for (const route of ROUTES) {
    const response = await fetch(`${baseUrl}${route}`);
    results.push({ route, status: response.status, bytes: (await response.text()).length });
  }
  return results;
}

async function runAlone({ label, command, args, cwd, port, otherPort }) {
  if (await listening(port)) throw new Error(`port ${port} is already in use; stop it first`);
  if (await listening(otherPort)) {
    throw new Error(`the other project is running on ${otherPort}; stop it so this check means something`);
  }

  const child = spawn(command, args, { cwd, stdio: "ignore", detached: true });
  try {
    if (!(await waitForReady(port, 60_000))) throw new Error(`${label} never listened on ${port}`);
    if (await listening(otherPort)) throw new Error(`${label} started the other project on ${otherPort}`);

    const results = await probe(`http://127.0.0.1:${port}`);
    const bad = results.filter((item) => item.status !== 200 || item.bytes === 0);
    if (bad.length > 0) throw new Error(`${label} served ${JSON.stringify(bad)}`);

    console.log(`${label}: started alone on ${port} with ${otherPort} closed`);
    for (const item of results) console.log(`  ${item.route} -> ${item.status} (${item.bytes} bytes)`);
  } finally {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
    await delay(500);
  }
}

await runAlone({
  label: "PYSX",
  command: "uv",
  args: ["run", "--project", ".", "pysx", "--app", "app:app", "--port", "8761"],
  cwd: "fixtures/pysx-app",
  port: 8761,
  otherPort: 5175,
});

await runAlone({
  label: "Vite React",
  command: "npx",
  args: ["vite", "--port", "5175", "--strictPort", "--host", "127.0.0.1"],
  cwd: "fixtures/vite-react-app",
  port: 5175,
  otherPort: 8761,
});

console.log("\nNeither project needed the other to start or to serve its pages.");
