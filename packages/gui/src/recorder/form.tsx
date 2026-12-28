import type { Choice, PanelView } from "@atomy/core";
import { createContext, useContext, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { send } from "./channel";

interface PanelForm {
  readonly token: string;
  readonly acknowledged: number;
}

const FormContext = createContext<PanelForm>({ token: "", acknowledged: 0 });
let lastSequence = 0;

export function FormProvider({ view, children }: { view: PanelView; children: ReactNode }) {
  lastSequence = Math.max(lastSequence, view.acknowledged);
  return (
    <FormContext.Provider value={{ token: view.token, acknowledged: view.acknowledged }}>
      {children}
    </FormContext.Provider>
  );
}

export function useAct(): (action: string, key?: string | number) => void {
  const { token } = useContext(FormContext);
  return (action, key = "") => send({ type: "act", token, action, key: String(key) });
}

function useField<T extends string | boolean>(field: string, value: T): [T, (next: T) => void] {
  const { token, acknowledged } = useContext(FormContext);
  const [local, setLocal] = useState(value);
  const sent = useRef(0);
  useLayoutEffect(() => {
    if (acknowledged >= sent.current) setLocal(value);
  }, [value, acknowledged]);
  const change = (next: T): void => {
    lastSequence += 1;
    sent.current = lastSequence;
    setLocal(next);
    send({ type: "change", token, seq: lastSequence, field, value: next });
  };
  return [local, change];
}

interface TextProps {
  readonly field: string;
  readonly value: string;
  readonly name?: string;
  readonly placeholder?: string;
  readonly type?: "text" | "number" | "search";
}

export function TextInput({ field, value, name, placeholder, type = "text" }: TextProps) {
  const [local, change] = useField(field, value);
  return (
    <input
      name={field}
      type={type}
      aria-label={name}
      placeholder={placeholder}
      value={local}
      autoComplete="off"
      spellCheck={type === "text"}
      onChange={(event) => change(event.target.value)}
    />
  );
}

export function ProseField({ label, field, value }: { label: string; field: string; value: string }) {
  const [local, change] = useField(field, value);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  };
  return (
    <label>
      {label}
      <textarea
        name={field}
        rows={1}
        value={local}
        onKeyDown={onKeyDown}
        onChange={(event) => change(event.target.value.replace(/\s*\n\s*/g, " "))}
      />
    </label>
  );
}

export function TextField({ label, ...input }: TextProps & { label: string }) {
  return (
    <label>
      {label}
      <TextInput {...input} />
    </label>
  );
}

export function SelectField(props: { label: string; field: string; value: string; choices: readonly Choice[] }) {
  const [local, change] = useField(props.field, props.value);
  return (
    <label>
      {props.label}
      <select name={props.field} value={local} onChange={(event) => change(event.target.value)}>
        {props.choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function CheckField({ label, field, value }: { label: string; field: string; value: boolean }) {
  const [local, change] = useField(field, value);
  return (
    <label className="check">
      <input name={field} type="checkbox" checked={local} onChange={(event) => change(event.target.checked)} />
      <span>{label}</span>
    </label>
  );
}
