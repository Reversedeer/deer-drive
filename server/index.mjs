import { createApp } from './app.mjs';
import path from 'node:path';

const dataDir = path.resolve(process.env.DATA_DIR || 'data');
const app = await createApp({ dataDir });
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 3100);
app.server.listen(port, host, () => {
  console.log(`DeerDrive ready: http://${host}:${port}`);
  console.log(`Admin: http://${host}:${port}/admin/`);
  console.log(`Data directory: ${dataDir}`);
  if (app.setupRequired()) console.log(`First setup: copy the token from ${path.join(dataDir, 'setup-token')} into the setup page.`);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
  await app.close();
  process.exit(0);
});
