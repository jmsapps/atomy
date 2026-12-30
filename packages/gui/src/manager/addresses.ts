import type { Place } from "./useNavigation.js";

export type Page = Place | "block";

export interface Address {
  readonly page: Page;
  readonly projectId: string | null;
  readonly id: string | null;
}

const PROJECT_PAGES: Readonly<Partial<Record<Page, string>>> = {
  cases: "cases",
  blocks: "blocks",
  suites: "suites",
  environments: "environments",
  details: "details",
  values: "saved-values",
  data: "datasets",
  runs: "runs",
  import: "import",
  export: "export",
  settings: "settings",
};

const ITEM_PAGES: Readonly<Partial<Record<Page, string>>> = {
  editor: "cases/edit",
  history: "cases/runs",
  revisions: "cases/revisions",
  block: "blocks/edit",
  run: "runs/result",
  batch: "runs/batch",
};

const PROJECTS: Address = { page: "projects", projectId: null, id: null };

function pageAt(pages: Readonly<Partial<Record<Page, string>>>, path: string): Page | undefined {
  return (Object.keys(pages) as Page[]).find((page) => pages[page] === path);
}

export function pathOf({ page, projectId, id }: Address): string | null {
  if (page === "projects") return "/";
  if (projectId === null) return page === "settings" ? "/settings" : null;
  const item = ITEM_PAGES[page];
  if (item !== undefined) return id === null ? null : `/${projectId}/${item}/${id}`;
  return `/${projectId}/${PROJECT_PAGES[page]}`;
}

export function addressAt(path: string): Address {
  const [projectId, ...rest] = path.split("/").filter((part) => part !== "");
  if (projectId === undefined) return PROJECTS;
  if (projectId === "settings") return { page: "settings", projectId: null, id: null };
  const [collection, action, id] = rest;
  const item = id === undefined ? undefined : pageAt(ITEM_PAGES, `${collection}/${action}`);
  if (item !== undefined && id !== undefined) return { page: item, projectId, id };
  return { page: pageAt(PROJECT_PAGES, rest.join("/")) ?? "cases", projectId, id: null };
}
