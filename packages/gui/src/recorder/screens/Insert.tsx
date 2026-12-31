import type { InsertScreen } from "@atomy/core";
import { SelectField, TextField, TextInput, useAct } from "../form";

export function Insert({ screen }: { screen: InsertScreen }) {
  const act = useAct();
  return (
    <>
      <TextInput name="Search blocks" placeholder="Search blocks" type="search" field="query" value={screen.query} />
      <fieldset>
        <legend>Blocks</legend>
        {screen.blocks.length === 0 && <small>No blocks match.</small>}
        {screen.blocks.map((block) => (
          <label className="check choice" key={block.uuid}>
            <input
              type="radio"
              name="block"
              checked={screen.selected === block.uuid}
              onChange={() => act("choose", block.uuid)}
            />
            <span className="grow">{block.name}</span>
            <span className="small">{block.steps}</span>
          </label>
        ))}
      </fieldset>
      {screen.inputs.map((input) => {
        const label = input.required ? input.label : `${input.label} (optional)`;
        return input.choices === null ? (
          <TextField key={input.name} label={label} field={`input:${input.name}`} value={input.value} />
        ) : (
          <SelectField
            key={input.name}
            label={label}
            field={`input:${input.name}`}
            value={input.value}
            choices={[{ value: "", label: "Choose a value" }, ...input.choices]}
          />
        );
      })}
    </>
  );
}
