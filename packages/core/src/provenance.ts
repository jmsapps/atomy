/** OPS-04: who produced a definition. It never changes how it is validated. */
export type Origin = "user" | "recorder" | "agent";

export interface Actor {
  readonly origin: Origin;
  readonly name: string;
}

/**
 * OPS-04: an agent may draft and propose, but only a person publishes a revision.
 * A recorder's output is the person's own work arriving through a different door.
 */
export type Standing = "publish" | "propose";

export function standingOf(origin: Origin): Standing {
  return origin === "agent" ? "propose" : "publish";
}

/** OPS-04: the decisions that stay a person's to take, whoever prepared the work. */
export const USER_DECISIONS = ["approve a baseline", "resolve an import conflict"] as const;
export type UserDecision = (typeof USER_DECISIONS)[number];

export class DecisionRefused extends Error {
  constructor(
    readonly decision: UserDecision,
    readonly actor: Actor,
  ) {
    super(`Only a person can ${decision}. ${actor.name} is ${describe(actor.origin)}.`);
    this.name = "DecisionRefused";
  }
}

function describe(origin: Origin): string {
  return origin === "agent" ? "an agent" : origin === "recorder" ? "the recorder" : "a person";
}

export function requireUserDecision(decision: UserDecision, actor: Actor): void {
  if (actor.origin !== "user") throw new DecisionRefused(decision, actor);
}
