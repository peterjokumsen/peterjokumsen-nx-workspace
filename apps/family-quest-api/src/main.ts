import express from 'express';
import { SyntheticFamilyQuestRepository } from '@peterjokumsen/family-quest/domain';
import { createFamilyQuestApi } from '@peterjokumsen/family-quest/api';
import {
  GoogleSheetsHttpTransport,
  SheetsFamilyQuestRepository,
} from '@peterjokumsen/family-quest/sheets';
import { createInMemoryWriteSerializer } from '@peterjokumsen/family-quest/sheets';

const port = Number(process.env.PORT ?? 3333);
const trustedIngress = process.env.FAMILY_QUEST_TRUSTED_INGRESS === 'true';
const allowSynthetic = process.env.FAMILY_QUEST_ALLOW_SYNTHETIC === 'true';

const repositoryMode = process.env.FAMILY_QUEST_REPOSITORY ?? 'mock';
let repository;
if (repositoryMode === 'google-staging' || repositoryMode === 'google-production') {
  const environment = repositoryMode === 'google-staging' ? 'staging' : 'production';
  const spreadsheetId = process.env.FAMILY_QUEST_SPREADSHEET_ID;
  if (!spreadsheetId) {
    throw new Error('FAMILY_QUEST_SPREADSHEET_ID is required for Google repository mode');
  }
  const transport = new GoogleSheetsHttpTransport({
    spreadsheetId,
    environment,
  });
  repository = new SheetsFamilyQuestRepository({
    transport,
    spreadsheetId,
    serializer: createInMemoryWriteSerializer(),
  });
} else {
  repository = new SyntheticFamilyQuestRepository();
}
const api = createFamilyQuestApi({
  repository,
  trustedIngress,
  allowSyntheticIdentities: allowSynthetic,
});

const app = express();
app.use(express.json());

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', repository: 'synthetic' });
});

app.all('/api/*', async (req, res) => {
  const headers: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    headers[k] = Array.isArray(v) ? v[0] : v;
  }
  const response = await api.handle({
    method: req.method,
    path: req.path,
    headers,
    body: req.body,
  });
  res.status(response.status as number);
  if (response.headers) {
    for (const [k, v] of Object.entries(response.headers)) {
      res.setHeader(k, v);
    }
  }
  res.json(response.body ?? null);
});

app.listen(port, () => {
  console.log(`Family Quest API listening on http://localhost:${port}`);
  console.log(`trustedIngress=${trustedIngress} allowSynthetic=${allowSynthetic}`);
});
