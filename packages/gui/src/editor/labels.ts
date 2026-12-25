import type { NumberedStep, Step } from "@atomy/core";

const KINDS: Record<Step["kind"], string> = {
  action: "Action",
  assert: "Check",
  screenshot: "Screenshot",
  block: "Block",
  manual: "Manual step",
};

export function stepLabel(steps: readonly NumberedStep[], operationId: string): string {
  const step = steps.find((entry) => entry.operations.some((operation) => operation.id === operationId));
  if (step === undefined) return "a removed step";
  if (step.operations.length === 1) return `Step ${step.number}`;
  const at = step.operations.findIndex((operation) => operation.id === operationId);
  return `${KINDS[step.operations[at]!.kind]} ${step.number}.${at + 1}`;
}

export const ACTION_LABELS: Record<NonNullable<Step["action"]>, string> = {
  goto: "Open a page",
  fill: "Type",
  click: "Click",
  select: "Choose an option",
  check: "Tick",
  uncheck: "Untick",
  press: "Press a key",
  scrollUntil: "Scroll until visible",
};

export const VALUE_LABELS: Partial<Record<NonNullable<Step["action"]>, string>> = {
  goto: "Page to open",
  fill: "Text",
  select: "Option",
  press: "Key",
};
