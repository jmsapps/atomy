import type { CaseDefinition, Step } from "@atomy/core";
import { newUuid } from "@atomy/core";

export function loginCase(options: { uuid?: string; tcid?: string; name?: string } = {}): CaseDefinition {
  const uuid = options.uuid ?? newUuid();
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: options.tcid ?? "LOGIN-001",
    name: options.name ?? "Successful login",
    revisionId: newUuid(),
    sections: [
      {
        id: "credentials",
        name: "Enter credentials",
        steps: [
          { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
          {
            id: "email",
            kind: "action",
            enabled: true,
            action: "fill",
            target: { label: "Email" },
            value: "{credential: qa.username}",
          },
          {
            id: "password",
            kind: "action",
            enabled: true,
            action: "fill",
            target: { label: "Password" },
            value: "{credential: qa.password}",
          },
        ],
      },
      {
        id: "submit",
        name: "Sign in and verify",
        steps: [
          {
            id: "sign-in",
            kind: "action",
            enabled: true,
            action: "click",
            target: { role: "button", name: "Sign in" },
          },
          {
            id: "heading",
            kind: "assert",
            enabled: true,
            target: { role: "heading", name: "Dashboard" },
            property: "visibility",
            operator: "visible",
          },
        ],
      },
    ],
  };
}

export function withSteps(definition: CaseDefinition, sectionId: string, steps: readonly Step[]): CaseDefinition {
  return {
    ...definition,
    sections: definition.sections.map((section) =>
      section.id === sectionId ? { ...section, steps } : section,
    ),
  };
}

export function appendStep(definition: CaseDefinition, sectionId: string, step: Step): CaseDefinition {
  return {
    ...definition,
    sections: definition.sections.map((section) =>
      section.id === sectionId ? { ...section, steps: [...section.steps, step] } : section,
    ),
  };
}
