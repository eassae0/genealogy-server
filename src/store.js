import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { characters, relations, originalCharacters, originalRelations } from './demo.js';

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function reaches(edges, from, target, ignored) {
  const pending = [from];
  const visited = new Set();
  while (pending.length) {
    const current = pending.pop();
    if (current === target) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const edge of edges) {
      if (edge !== ignored && edge.parent === current) pending.push(edge.child);
    }
  }
  return false;
}

export function openStore(filename) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const database = new DatabaseSync(filename);
  database.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS characters (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      species TEXT NOT NULL,
      description TEXT NOT NULL,
      portrait INTEGER NOT NULL CHECK (portrait BETWEEN 0 AND 35)
    );
    CREATE TABLE IF NOT EXISTS relations (
      parent TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
      child TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
      PRIMARY KEY (parent, child),
      CHECK (parent <> child)
    );
    CREATE INDEX IF NOT EXISTS relations_by_child ON relations(child);
    CREATE TABLE IF NOT EXISTS initial_setup (id INTEGER PRIMARY KEY CHECK (id = 1));
  `);
  // SQLite cannot widen a CHECK constraint in place. Keep relations intact during the swap.
  if (database.prepare('PRAGMA user_version').get().user_version === 0) {
    database.exec('PRAGMA foreign_keys = OFF');
    try {
      transaction(() => {
        if (database.prepare('PRAGMA user_version').get().user_version !== 0) return;
        if (database.prepare('SELECT 1 FROM initial_setup').get()) {
          const oldCards = database.prepare('SELECT * FROM characters ORDER BY rowid').all();
          const oldEdges = database.prepare('SELECT parent, child FROM relations ORDER BY rowid').all();
          database.exec(`
            CREATE TABLE expanded (
              id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, species TEXT NOT NULL,
              description TEXT NOT NULL, portrait INTEGER NOT NULL CHECK (portrait BETWEEN 0 AND 35)
            );
            INSERT INTO expanded SELECT * FROM characters;
            DROP TABLE characters;
            ALTER TABLE expanded RENAME TO characters;
          `);
          if (JSON.stringify(oldCards) === JSON.stringify(originalCharacters)
              && JSON.stringify(oldEdges) === JSON.stringify(originalRelations)) {
            database.exec('DELETE FROM relations; DELETE FROM characters; DELETE FROM initial_setup');
          }
          if (database.prepare('PRAGMA foreign_key_check').get()) throw new Error('Invalid genealogy');
        }
        database.exec('PRAGMA user_version = 1');
      });
    } finally {
      database.exec('PRAGMA foreign_keys = ON');
    }
  }
  const statements = {
    characters: database.prepare('SELECT * FROM characters ORDER BY rowid'),
    findCharacter: database.prepare('SELECT * FROM characters WHERE id = ?'),
    insertCharacter: database.prepare('INSERT INTO characters VALUES (?, ?, ?, ?, ?)'),
    updateCharacter: database.prepare('UPDATE characters SET name = ?, species = ?, description = ?, portrait = ? WHERE id = ?'),
    deleteCharacter: database.prepare('DELETE FROM characters WHERE id = ?'),
    relations: database.prepare('SELECT parent, child FROM relations ORDER BY rowid'),
    insertRelation: database.prepare('INSERT INTO relations VALUES (?, ?)'),
    deleteRelation: database.prepare('DELETE FROM relations WHERE parent = ? AND child = ?'),
    ready: database.prepare('SELECT 1'),
  };

  function transaction(action, mode = 'IMMEDIATE') {
    database.exec(`BEGIN ${mode}`);
    try {
      const result = action();
      database.exec('COMMIT');
      return result;
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }

  function insert({ id, name, species, description, portrait }) {
    statements.insertCharacter.run(id, name, species, description, portrait);
  }

  function requireCharacter(id) {
    const character = statements.findCharacter.get(id);
    if (!character) throw new ApiError(404, 'character_not_found', 'Персонаж не найден.');
    return character;
  }

  transaction(() => {
    if (database.prepare('SELECT 1 FROM initial_setup').get()) return;
    for (const character of characters) insert(character);
    for (const { parent, child } of relations) statements.insertRelation.run(parent, child);
    database.exec('INSERT INTO initial_setup VALUES (1)');
  });

  return {
    close: () => database.close(),
    ready: () => statements.ready.get(),
    getGenealogy: () => transaction(() => ({
      characters: statements.characters.all(),
      relations: statements.relations.all(),
    }), 'DEFERRED'),
    listCharacters: () => statements.characters.all(),
    listRelations: () => statements.relations.all(),
    getCharacter: requireCharacter,
    createCharacter(fields) {
      const character = { id: randomUUID(), ...fields };
      insert(character);
      return character;
    },
    updateCharacter(id, fields) {
      return transaction(() => {
        const character = { ...requireCharacter(id), ...fields };
        const { name, species, description, portrait } = character;
        statements.updateCharacter.run(name, species, description, portrait, id);
        return character;
      });
    },
    deleteCharacter(id) {
      if (!statements.deleteCharacter.run(id).changes) {
        throw new ApiError(404, 'character_not_found', 'Персонаж не найден.');
      }
    },
    createRelation(parent, child) {
      return transaction(() => {
        requireCharacter(parent);
        requireCharacter(child);
        const current = statements.relations.all();
        if (parent === child) throw new ApiError(409, 'self_relation', 'Выберите другого персонажа.');
        if (current.some((edge) => edge.parent === parent && edge.child === child)) {
          throw new ApiError(409, 'duplicate_relation', 'Эта связь уже есть в дереве.');
        }
        if (reaches(current, child, parent)) {
          throw new ApiError(409, 'ancestry_cycle', 'Такая связь замкнёт родословную в круг.');
        }
        if (reaches(current, parent, child)) {
          throw new ApiError(409, 'indirect_relation', 'Персонажи уже связаны через другое поколение.');
        }
        const relation = { parent, child };
        const next = [...current, relation];
        const removedRelations = current.filter((edge) => reaches(next, edge.parent, edge.child, edge));
        statements.insertRelation.run(parent, child);
        for (const edge of removedRelations) statements.deleteRelation.run(edge.parent, edge.child);
        return { relation, removedRelations };
      });
    },
    deleteRelation(parent, child) {
      if (!statements.deleteRelation.run(parent, child).changes) {
        throw new ApiError(404, 'relation_not_found', 'Родственная связь не найдена.');
      }
    },
  };
}
