import express from 'express';
import { SyntheticFamilyQuestRepository } from '@peterjokumsen/family-quest/domain';
import { createFamilyQuestApi } from '@peterjokumsen/family-quest/api';

const port = Number(process.env.PORT ?? 3333);
const trustedIngress = process.env.FAMILY_QUEST_TRUSTED_INGRESS === 'true';
const allowSynthetic = process.env.FAMILY_QUEST_ALLOW_SYNTHETIC === 'true';

const repository = new SyntheticFamilyQuestRepository();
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
