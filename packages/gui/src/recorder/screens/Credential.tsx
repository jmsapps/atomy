import type { CredentialRole, CredentialScreen, RecorderControl } from "@atomy/core";
import { useState } from "react";
import { isHidden, ROLE_LABELS } from "../../credential-roles";
import { VaultNotice } from "../../workspace/VaultNotice";
import { useAct } from "../form";

type EnteredValue = Pick<Extract<RecorderControl, { type: "save-value" }>, "role" | "name" | "value">;

export function enteredValue(form: HTMLFormElement): EnteredValue {
  const entered = new FormData(form);
  return {
    role: String(entered.get("role")) as CredentialRole,
    name: String(entered.get("name")),
    value: String(entered.get("value")),
  };
}

export function Credential({ screen }: { screen: CredentialScreen }) {
  const act = useAct();
  return (
    <>
      <p>
        {screen.project}
        <small>
          {screen.site} · {screen.field}
        </small>
      </p>
      {screen.neededBy !== null && (
        <p className="notice warn">
          {screen.neededBy} needs {screen.field}, and it isn’t in your vault. Saving it here fixes every test that uses it.
        </p>
      )}
      <VaultNotice
        vault={screen.vault}
        busy={screen.busy}
        onUnlock={() => act("unlock")}
        onCheckAgain={() => act("check-vault")}
      />
      {screen.mode === "use" ? <ChooseValue screen={screen} /> : <EnterValue screen={screen} />}
    </>
  );
}

function ChooseValue({ screen }: { screen: CredentialScreen }) {
  const act = useAct();
  return (
    <>
      {screen.choices.length === 0 ? (
        <p>Nothing is saved for this field yet.</p>
      ) : (
        <div className="choices" role="group" aria-label={`Saved values for ${screen.field}`}>
          {screen.choices.map((choice) => (
            <button
              type="button"
              key={choice.value}
              disabled={screen.busy || screen.vault.state !== "ready"}
              onClick={() => act("bind", choice.value)}
            >
              Use {choice.label}
            </button>
          ))}
        </div>
      )}
      <button type="button" className="link start" onClick={() => act("create")}>
        Save a new value
      </button>
    </>
  );
}

function EnterValue({ screen }: { screen: CredentialScreen }) {
  const act = useAct();
  const [role, setRole] = useState(screen.role);
  return (
    <>
      <label>
        Value
        <input
          key={isHidden(role) ? "hidden" : "shown"}
          name="value"
          type={isHidden(role) ? "password" : "text"}
          defaultValue={screen.typed}
          autoComplete="off"
          spellCheck={false}
          required
          data-first-field
        />
      </label>
      <div className="cols">
        <label>
          Use as
          <select name="role" value={role} onChange={(event) => setRole(event.target.value as CredentialRole)}>
            {Object.entries(ROLE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Name in your vault
          <input name="name" defaultValue={screen.name} autoComplete="off" required />
        </label>
      </div>
      <small>Kept in Atomy’s vault on this computer. Your test only refers to it, so sharing the test never shares the value.</small>
      {screen.choices.length > 0 && (
        <button type="button" className="link start" onClick={() => act("use")}>
          Use a value you already saved
        </button>
      )}
    </>
  );
}
