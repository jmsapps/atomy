import { withCurrentBlockName, type BlockSummary, type Step } from "@atomy/core";

export function currentBlockNames(blocks: readonly BlockSummary[]): (step: Step) => Step {
  const names = new Map(blocks.map((block) => [block.uuid, block.name]));
  return (step) => withCurrentBlockName(step, (uuid) => names.get(uuid));
}
