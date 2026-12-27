import { GoogleSheetsHttpTransport } from '@peterjokumsen/family-quest/sheets';

const spreadsheetId = process.env.FAMILY_QUEST_SPREADSHEET_ID as string;
const environment = (process.env.GOOGLE_SERVICE_ACCOUNT_ENV ?? 'staging') as 'staging' | 'production';

async function main() {
  const transport = new GoogleSheetsHttpTransport({ spreadsheetId, environment });
  const meta = await transport.getSpreadsheet(spreadsheetId);
  console.log('Title:', meta.properties?.title);
  const names = meta.sheets.map((s) => s.properties.title);
  console.log('Sheets:', names.join(', '));
  const ranges = names.map((n) => `${n}!A1:Z1`);
  const vr = await transport.batchGetValues(spreadsheetId, ranges);
  for (const r of vr) {
    const sheet = r.range.split('!')[0].replace(/^'/, '').replace(/'$/, '');
    console.log(`\n[${sheet}] header:`, JSON.stringify(r.values?.[0] ?? []));
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
