import express from 'express';
import { ApiError } from './store.js';

const lengths = { name: 35, species: 60, description: 400 };
const fields = ['name', 'species', 'description', 'portrait'];

function invalid(message) {
  return new ApiError(400, 'invalid_input', message);
}

function bodyOf(request) {
  if (!request.is('application/json')) {
    throw new ApiError(415, 'unsupported_media_type', 'Отправьте данные в формате JSON.');
  }
  if (!request.body || Array.isArray(request.body) || typeof request.body !== 'object') {
    throw invalid('Тело запроса должно быть JSON-объектом.');
  }
  return request.body;
}

function characterFields(request, partial = false) {
  const body = bodyOf(request);
  const keys = Object.keys(body);
  if (keys.some((key) => !fields.includes(key))) throw invalid('Неизвестное поле персонажа.');
  if (partial && !keys.length) throw invalid('Укажите поля для обновления персонажа.');
  const result = partial ? {} : { species: '', description: '', portrait: 5 };
  for (const [key, limit] of Object.entries(lengths)) {
    if (!Object.hasOwn(body, key)) continue;
    const value = body[key];
    if (typeof value !== 'string' || value.trim().length > limit) {
      throw invalid(`Поле «${key}» должно быть строкой длиной до ${limit} символов.`);
    }
    result[key] = value.trim();
  }
  if ((!partial || Object.hasOwn(body, 'name')) && !result.name) {
    throw invalid('Укажите имя персонажа.');
  }
  if (Object.hasOwn(body, 'portrait')) {
    if (!Number.isInteger(body.portrait) || body.portrait < 0 || body.portrait > 35) {
      throw invalid('Номер портрета должен быть целым числом от 0 до 35.');
    }
    result.portrait = body.portrait;
  }
  return result;
}

function relationFields(request) {
  const { parent, child, ...extra } = bodyOf(request);
  if (Object.keys(extra).length || ![parent, child].every((id) =>
    typeof id === 'string' && /^[a-z0-9-]{1,64}$/i.test(id))) {
    throw invalid('Укажите идентификаторы parent и child.');
  }
  return { parent, child };
}

export function createApp(store, { allowedOrigins = ['https://eassae0.github.io'] } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use('/api', (request, response, next) => {
    const origin = request.get('Origin');
    response.vary('Origin');
    if (origin && (allowedOrigins.includes(origin) || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin))) {
      response.set({
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
    }
    if (request.method === 'OPTIONS') return response.sendStatus(204);
    next();
  });
  app.use('/api', express.json({ limit: '16kb' }));

  app.get('/api/health', (_request, response) => {
    store.ready();
    response.json({ status: 'ok' });
  });
  app.get('/api/genealogy', (_request, response) => response.json(store.getGenealogy()));
  app.get('/api/characters', (_request, response) => response.json(store.listCharacters()));
  app.get('/api/characters/:id', (request, response) => response.json(store.getCharacter(request.params.id)));
  app.post('/api/characters', (request, response) => {
    const character = store.createCharacter(characterFields(request));
    response.location(`/api/characters/${character.id}`).status(201).json(character);
  });
  app.patch('/api/characters/:id', (request, response) => {
    response.json(store.updateCharacter(request.params.id, characterFields(request, true)));
  });
  app.delete('/api/characters/:id', (request, response) => {
    store.deleteCharacter(request.params.id);
    response.sendStatus(204);
  });
  app.get('/api/relations', (_request, response) => response.json(store.listRelations()));
  app.post('/api/relations', (request, response) => {
    const { parent, child } = relationFields(request);
    response.status(201).json(store.createRelation(parent, child));
  });
  app.delete('/api/relations/:parent/:child', (request, response) => {
    store.deleteRelation(request.params.parent, request.params.child);
    response.sendStatus(204);
  });

  app.use((_request, _response, next) => next(new ApiError(404, 'not_found', 'Маршрут не найден.')));
  app.use((error, _request, response, _next) => {
    if (error instanceof ApiError) {
      return response.status(error.status).json({ code: error.code, message: error.message });
    }
    if (error.type === 'entity.parse.failed') {
      return response.status(400).json({ code: 'invalid_json', message: 'Не удалось разобрать JSON.' });
    }
    if (error.type === 'entity.too.large') {
      return response.status(413).json({ code: 'body_too_large', message: 'Тело запроса слишком большое.' });
    }
    if (error.status === 400 || error.status === 415) {
      return response.status(error.status).json({ code: 'invalid_request', message: 'Некорректный запрос.' });
    }
    if (error.errcode === 5 || error.errcode === 6) {
      return response.set('Retry-After', '1').status(503).json({ code: 'database_busy', message: 'База занята. Повторите запрос.' });
    }
    console.error(error);
    response.status(500).json({ code: 'internal_error', message: 'Внутренняя ошибка сервера.' });
  });
  return app;
}
