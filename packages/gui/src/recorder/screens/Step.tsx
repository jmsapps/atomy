import type { StepScreen } from "@atomy/core";
import { useEffect, useRef } from "react";
import { CheckField, ProseField, TextField, TextInput, useAct } from "../form";
import { OperationIssue, ValueSourceNote } from "./Operations";

export function Step({ screen }: { screen: StepScreen }) {
  const act = useAct();
  const { block } = screen;
  const blockFields = useRef<HTMLDivElement>(null);
  const showsBlock = block?.on === true;
  useEffect(() => {
    if (showsBlock) blockFields.current?.scrollIntoView({ block: "end" });
  }, [showsBlock]);
  return (
    <>
      <details className="small">
        <summary>{screen.counts}</summary>
        <div className="stack">
          {screen.checks.map((check) => (
            <TextField key={check.key} label="Check instruction" field={`action:${check.key}`} value={check.text} />
          ))}
          {screen.details.map((detail, index) => (
            <small key={index}>{detail}</small>
          ))}
        </div>
      </details>
      <ProseField label="Instruction" field="text" value={screen.text} />
      {screen.actions.length > 0 && (
        <div className="lines" role="group" aria-label="Action instructions">
          <strong className="small">Action instructions</strong>
          {screen.actions.map((action, index) => (
            <div className="line" key={action.key}>
              <span>{index + 1}</span>
              <TextInput name={`Action ${index + 1} instruction`} field={`action:${action.key}`} value={action.text} />
              <ValueSourceNote operation={action} />
            </div>
          ))}
        </div>
      )}
      {screen.actions.map((action, index) => (
        <OperationIssue key={action.key} operation={action} label={`Action ${index + 1}`} />
      ))}
      {screen.checks.map((check) => (
        <OperationIssue key={check.key} operation={check} label={check.text} />
      ))}
      <ProseField label="Expected result" field="expected" value={screen.expected} />
      {screen.captions.map((caption, index) => (
        <TextField
          key={caption.key}
          label={screen.captions.length === 1 ? "Screenshot caption" : `Screenshot caption ${index + 1}`}
          field={`caption:${caption.key}`}
          value={caption.text}
        />
      ))}
      {block !== null && <CheckField label="Save as Block" field="block" value={block.on} />}
      {block?.on === true && (
        <div className="stack" ref={blockFields}>
          <TextField label="Block name" field="blockName" value={block.name} />
          <small>A block repeats your actions on whatever page is open when you insert it.</small>
        </div>
      )}
      {block?.on === true && block.remedy !== null && (
        <p className="notice bad" role="alert">
          {block.name.trim()} is in use.{" "}
          <button type="button" className="link" onClick={() => act("use-block-name")}>
            Use {block.remedy}
          </button>
        </p>
      )}
    </>
  );
}
