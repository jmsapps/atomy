import ExcelJS from "exceljs";

export const SPEC_YAML = `formatVersion: 2
group:
  name: Login
  order: 1
  sheet: Login
caseOrder: 1
case:
  schemaVersion: 2
  kind: case
  uuid: 9a7b3c21-3a65-4e51-8c82-16307b60b721
  id: "0007"
  name: Sign-in page is available
  revisionId: b8605fad-e6f3-4f82-a379-03c3a0dc880d
  sections:
    - id: login
      name: Login
      steps:
        - id: verify-login
          enabled: true
          instruction: Open the login page.
          expected: The Sign in heading is visible.
          operations:
            - id: open
              kind: action
              enabled: true
              action: goto
              value: "http://127.0.0.1:5174/login"
            - id: heading
              kind: assert
              enabled: true
              target: {role: heading, name: Sign in}
              property: visibility
              operator: visible
dependencies: []
resolutions: []
assets: []
history:
  - entityId: 9a7b3c21-3a65-4e51-8c82-16307b60b721
    revisionId: b8605fad-e6f3-4f82-a379-03c3a0dc880d
    parentRevisionIds: []
`;

export interface SheetRows {
  readonly name: string;
  readonly headers?: readonly string[];
  readonly rows: readonly (readonly (string | { formula: string })[])[];
}

export async function workbookBytes(sheets: readonly SheetRows[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  for (const spec of sheets) {
    const sheet = workbook.addWorksheet(spec.name);
    sheet.addRow([...(spec.headers ?? ["YAML"])]);
    for (const values of spec.rows) {
      const row = sheet.addRow([]);
      values.forEach((value, column) => {
        row.getCell(column + 1).value = value;
      });
    }
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
