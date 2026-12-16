export const FAILURE_CATEGORIES = [
  "assertion",
  "capture",
  "environment",
  "harness",
  "validation",
  "cancelled",
  "pending-approval",
] as const;

export type FailureCategory = (typeof FAILURE_CATEGORIES)[number];

export interface FailureDetail {
  readonly category: FailureCategory;
  readonly message: string;
  readonly source?: string;
  readonly expected?: string;
  readonly observed?: string;
}

export class AtomyError extends Error {
  readonly category: FailureCategory;
  readonly source: string | undefined;

  constructor(category: FailureCategory, message: string, source?: string) {
    super(message);
    this.name = "AtomyError";
    this.category = category;
    this.source = source;
  }

  toDetail(): FailureDetail {
    return this.source === undefined
      ? { category: this.category, message: this.message }
      : { category: this.category, message: this.message, source: this.source };
  }
}

export class HarnessError extends AtomyError {
  constructor(message: string, source?: string) {
    super("harness", message, source);
    this.name = "HarnessError";
  }
}

export function isProductFailure(detail: FailureDetail): boolean {
  return detail.category === "assertion" || detail.category === "capture";
}
