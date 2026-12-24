import type { Choice } from "@atomy/core";

export function startChoices(canOpenRecorded: boolean): readonly Choice[] {
  return [
    ...(canOpenRecorded ? [{ value: "recorded", label: "Open recorded page" }] : []),
    { value: "current", label: "Start on current page" },
  ];
}
