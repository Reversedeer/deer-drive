import { createApp } from './app.mjs';
import path from 'node:path';

const dataDir = path.resolve(process.env.DATA_DIR || 'data');
let app;
try {
  app = await createApp({ dataDir });
} catch (error) {
  // A startup failure is nearly always a configuration problem an operator has to fix (missing
  // bind mount, unset TRUSTED_PROXIES, ...). Print one actionable line instead of a stack trace,
  // which the container restart loop would otherwise bury in the logs.
  console.error(`启动失败：${error.message}`);
  if (process.env.DEBUG) console.error(error);
  process.exit(1);
}
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 3100);
app.server.listen(port, host, () => {
  console.log(`DeerDrive ready: ${process.env.PUBLIC_ORIGIN || `http://${host}:${port}`}`);
  console.log(`Admin: ${process.env.ADMIN_ORIGIN || '未配置 ADMIN_ORIGIN'}`);
  console.log(`Data directory: ${dataDir}`);
  if (app.setupRequired()) console.log(`First setup: copy the token from ${path.join(dataDir, 'setup-token')} into the setup page.`);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
  await app.close();
  process.exit(0);
});
