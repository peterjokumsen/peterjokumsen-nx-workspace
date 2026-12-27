import {
  GoogleSheetsHttpTransport,
  createInMemoryWriteSerializer,
  initializeFamilyQuestSchema,
  seedFamilyQuestSheets,
} from '@peterjokumsen/family-quest/sheets';
import { createSyntheticFamilyQuestSeed } from '@peterjokumsen/family-quest/sheets';

const spreadsheetId = process.env.FAMILY_QUEST_SPREADSHEET_ID as string;
const environment = (process.env.GOOGLE_SERVICE_ACCOUNT_ENV ?? 'staging') as
  | 'staging'
  | 'production';

if (!spreadsheetId) {
  throw new Error('FAMILY_QUEST_SPREADSHEET_ID is required');
}

const transport = new GoogleSheetsHttpTransport({ spreadsheetId, environment });
const serializer = createInMemoryWriteSerializer();

async function main() {
  const metadata = await transport.getSpreadsheet(spreadsheetId);
  console.log('Spreadsheet title:', metadata.properties?.title);
  console.log('Existing sheets:', metadata.sheets.map((s) => s.properties.title).join(', '));
  console.log('Initializing Family Quest sheet schema...');
  await initializeFamilyQuestSchema({ transport, spreadsheetId, serializer });
  console.log('Seeding synthetic data...');
  await seedFamilyQuestSheets(
    { transport, spreadsheetId, serializer },
    createSyntheticFamilyQuestSeed(),
  );
  console.log('Done. Sheet is ready for API integration testing.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
