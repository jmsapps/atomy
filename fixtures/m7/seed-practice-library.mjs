import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

async function workspaceStore() {
  const packaged = new URL("../../server/index.js", import.meta.url);
  const checkout = new URL("../../packages/backend/dist/index.js", import.meta.url);
  return (await import(existsSync(packaged) ? packaged.href : checkout.href)).WorkspaceStore;
}

const goto = (id, value) => ({ id, kind: "action", enabled: true, action: "goto", value });
const fill = (id, label, value) => ({ id, kind: "action", enabled: true, action: "fill", target: { label }, value });
const click = (id, name) => ({ id, kind: "action", enabled: true, action: "click", target: { role: "button", name } });
const visible = (id, target) => ({ id, kind: "assert", enabled: true, property: "visibility", operator: "visible", target });

export async function seedPracticeLibrary(file, local = "http://127.0.0.1:5174", sit = "http://127.0.0.1:5175") {
  const WorkspaceStore = await workspaceStore();
  const store = new WorkspaceStore(file);
  try {
    const project = store.createWorkspace("Customer Portal").id;
    store.selectEnvironment(project, store.createEnvironment(project, { name: "LOCAL", baseUrl: local, sites: [] }));
    store.createEnvironment(project, { name: "SIT", baseUrl: sit, sites: [] });

    const blockUuid = store.createBlock(project, "BLK-LOGIN", "Login");
    const block = store.saveBlock(blockUuid, {
      schemaVersion: 1, kind: "block", uuid: blockUuid, id: "BLK-LOGIN", name: "Login", revisionId: randomUUID(),
      inputs: [{ name: "username", type: "credential", required: true }, { name: "password", type: "credential", required: true }],
      steps: [fill("email", "Email", "{input: username}"), fill("password", "Password", "{input: password}"), click("submit", "Sign in")],
    });

    const tableUuid = store.createDataset(project, "DATA-SEARCH", "Customer searches");
    const table = store.saveDataset(tableUuid, {
      schemaVersion: 1, kind: "dataset", uuid: tableUuid, id: "DATA-SEARCH", name: "Customer searches", revisionId: randomUUID(),
      columns: [{ name: "name", type: "text", required: true }],
      rows: [{ id: "missing", values: { name: "Nobody Here" } }, { id: "ada", values: { name: "Ada Fairweather" } }],
    });

    const login = () => [
      goto("open", "/login"),
      {
        id: "login", kind: "block", enabled: true, occurrenceId: "login",
        blockRef: { uuid: blockUuid, revisionId: block.revisionId, id: "BLK-LOGIN", name: "Login", follow: "latest" },
        bindings: { username: "{credential: cred_00000000000000000000000000000001}", password: "{credential: cred_00000000000000000000000000000002}" },
      },
    ];
    const groups = new Map(["Accounts", "Customers"].map((name) => [name, store.createGroup(project, name)]));
    const addCase = (tcid, name, group, steps, extra = {}) => {
      const uuid = store.createCase(project, tcid, name);
      store.saveSnapshot(uuid, {
        schemaVersion: 1, kind: "case", uuid, id: tcid, name, revisionId: randomUUID(),
        credentials: [
          { id: "cred_00000000000000000000000000000001", role: "username", site: "/", field: "Email" },
          { id: "cred_00000000000000000000000000000002", role: "password", site: "/", field: "Password" },
        ],
        ...extra,
        sections: [{ id: "main", name: "Main", steps: [...login(), ...steps] }],
      });
      store.moveCase(project, uuid, groups.get(group));
    };

    addCase("ACC-001", "Sign in", "Accounts", [visible("dashboard", { role: "heading", name: "Dashboard" })]);
    addCase("ACC-002", "Register a customer", "Accounts", [goto("register", "/register"), visible("form", { label: "Customer name" })]);
    addCase("CUS-001", "Search customers", "Customers", [
      click("customers", "Customers"),
      fill("search", "Search customers", "{dataset: name}"),
      visible("ada", { role: "button", name: "View Ada Fairweather" }),
    ], { dataset: { uuid: tableUuid, revisionId: table.revisionId, rows: ["missing", "ada"] } });
  } finally {
    store.close();
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [file, local, sit] = process.argv.slice(2);
  if (file === undefined) {
    console.error("usage: node seed-practice-library.mjs <new-file.sqlite> [local-address] [sit-address]");
    process.exit(2);
  }
  if (existsSync(file)) {
    console.error(`${file} already exists. Delete it, or name another file.`);
    process.exit(2);
  }
  await seedPracticeLibrary(file, local, sit);
  console.log(`Wrote the practice library to ${file}`);
}
