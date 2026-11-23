// Isolated local browser fixture, not production initialization.
import { createApp } from '../server/app.mjs';
import { createSession } from './script-session.mjs';
import { writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { createTestDirectory } from './test-output.mjs';

const fixtureDir = await createTestDirectory('browser-');
const dataDir = path.join(fixtureDir, 'data');
const app = await createApp({ dataDir, setupToken: 'browser-fixture-token-long', minFreeBytes: 0, requireMfa: false });
await new Promise(resolve => app.server.listen(3101, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:3101';
const password = `Aa1!${randomBytes(20).toString('base64url')}`;
const admin = createSession(base);
await admin.setup('browser-fixture-token-long', 'preview-admin', password);
const samples = [
  ['欢迎使用 DeerDrive.txt', '开始使用', 'public', '这是本地验收用的真实示例文件。可下载检查中文文件名与内容。\n'],
  ['上传与下载说明.md', '使用指南', 'public', '# 上传与下载\n浏览器上传支持进度与取消。下载器支持 Range 分段续传。\n'],
  ['我的待办.txt', '', 'private', '此文件是私有资料，只对上传者和管理员可见。\n'],
  ['设计规范.md', '项目资料/2026/设计', 'public', '# 多层目录验收\n'],
  ['设计规范.md', '项目资料/2025', 'private', '# 不同目录的同名文件\n'],
  ['预算 & 进度.txt', '项目资料/2026', 'public', '特殊字符显示验收\n'],
];
for (const [name, folder, visibility, content] of samples) {
  await admin.upload({ name, folder, visibility, content: Buffer.from(content, 'utf8') });
}
const loginFile = path.join(fixtureDir, 'browser-login.json');
await writeFile(loginFile, JSON.stringify({ username: 'preview-admin', password, dataDir }), { mode: 0o600 });
console.log(`Browser fixture ready: ${base}; login stored in ${loginFile} (not production data)`);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => { await app.close(); process.exit(0); });
