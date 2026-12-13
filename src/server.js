import { createApp } from './app.js';
import { openStore } from './store.js';

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '0.0.0.0';
const filename = process.env.DB_PATH ?? 'data/genealogy.sqlite';
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT должен быть целым числом от 1 до 65535.');
}

const allowedOrigins = process.env.CORS_ORIGINS?.split(',').map((origin) => origin.trim()).filter(Boolean);
const store = openStore(filename);
const server = createApp(store, { allowedOrigins }).listen(port, host, () => {
  console.log(`Genealogy API listening on ${host}:${port}`);
});
server.once('error', (error) => {
  store.close();
  console.error(error);
  process.exitCode = 1;
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(() => store.close()));
}
