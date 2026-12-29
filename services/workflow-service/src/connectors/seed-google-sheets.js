import { fileURLToPath } from "node:url";
import { connectorBlueprintSchema } from "@orkiva/shared-contracts";
import "../config/env.js";
import { prisma } from "@orkiva/database";

export const GOOGLE_SHEETS_GET_ROWS_BLUEPRINT = {
  slug: "google-sheets-get-rows",
  name: "Google Sheets – Get Rows",
  description:
    "Reads rows from a Google Sheet range and converts them into objects for Repeat for Each Item loops.",
  category: "action",
  authType: "oauth2",
  isActive: true,
  inputFields: [
    {
      key: "spreadsheetId",
      label: "Spreadsheet ID",
      type: "string",
      required: true,
      placeholder: "1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms"
    },
    {
      key: "range",
      label: "Range",
      type: "string",
      required: true,
      defaultValue: "Sheet1!A1:E11",
      placeholder: "Sheet1!A1:E11"
    },
    {
      key: "maxRows",
      label: "Max Rows",
      type: "number",
      required: false,
      defaultValue: 10,
      placeholder: "10"
    }
  ],
  requestTemplate: {
    method: "GET",
    url: "https://sheets.googleapis.com/v4/spreadsheets/{{config.spreadsheetId}}/values/{{config.range}}",
    headers: {
      Accept: "application/json"
    },
    query: {}
  },
  responseTransform: "sheets_matrix_to_objects"
};

export const seedGoogleSheetsBlueprint = async (prismaClient = prisma) => {
  const validated = connectorBlueprintSchema.parse(GOOGLE_SHEETS_GET_ROWS_BLUEPRINT);

  return await prismaClient.connectorBlueprint.upsert({
    where: { slug: validated.slug },
    update: {
      name: validated.name,
      description: validated.description,
      category: validated.category,
      authType: validated.authType,
      isActive: validated.isActive,
      inputFields: validated.inputFields,
      requestTemplate: validated.requestTemplate,
      responseTransform: validated.responseTransform
    },
    create: {
      slug: validated.slug,
      name: validated.name,
      description: validated.description,
      category: validated.category,
      authType: validated.authType,
      isActive: validated.isActive,
      inputFields: validated.inputFields,
      requestTemplate: validated.requestTemplate,
      responseTransform: validated.responseTransform
    }
  });
};

const isDirectRun =
  process.argv[1] &&
  fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase();

if (isDirectRun) {
  try {
    const bp = await seedGoogleSheetsBlueprint();
    console.log(`Seeded connector blueprint: ${bp.slug} (${bp.id})`);
    console.log("");
    console.log("How to test with a real Google Sheet:");
    console.log('  1. Open Credentials -> Add Credential (provider: "custom" or "http_bearer")');
    console.log('  2. Store either:');
    console.log('     - OAuth2 token: { "accessToken": "<google-oauth-token>" }');
    console.log('     - API Key (read-only link-shared sheet): { "apiKey": "<google-sheets-api-key>" }');
    console.log("  3. Build or generate: trigger.schedule (0 9 * * *, Asia/Kolkata)");
    console.log("     -> action.connector (google-sheets-get-rows) -> logic.loop -> action.send_email");
    console.log("");
    console.log(
      "Note: Private SharePoint/OneDrive URLs cannot be read directly by this connector — export or migrate those rows into Google Sheets first."
    );
  } finally {
    await prisma.$disconnect();
  }
}
