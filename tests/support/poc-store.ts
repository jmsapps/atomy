import { writePocStore as write } from "../../fixtures/m7/make-poc-store.mjs";

export interface PocStore {
  readonly first: string;
  readonly second: string;
  readonly loginUuid: string;
  readonly otherUuid: string;
  readonly manualUuid: string;
  readonly draft: string;
  readonly pin: { uuid: string; revisionId: string; id: string };
}

export const writePocStore: (file: string, origin?: string) => PocStore = write;
