import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

const txDepthMap = new WeakMap<DatabaseSync, number>();

/**
 * Opens a Node 24 native SQLite database with WAL, foreign keys, and busy_timeout enabled.
 */
export function openDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    const resolvedDir = path.dirname(path.resolve(dbPath));
    fs.mkdirSync(resolvedDir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  return db;
}

/**
 * Runs a synchronous database callback inside an atomic BEGIN IMMEDIATE transaction.
 * Supports safe nesting via SQLite savepoints.
 */
export function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  const depth = txDepthMap.get(db) ?? 0;

  if (depth === 0) {
    db.exec('BEGIN IMMEDIATE');
    txDepthMap.set(db, 1);
    try {
      const result = fn();
      db.exec('COMMIT');
      txDepthMap.set(db, 0);
      return result;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } finally {
        txDepthMap.set(db, 0);
      }
      throw error;
    }
  }

  const savepoint = `sp_${depth}`;
  db.exec(`SAVEPOINT ${savepoint}`);
  txDepthMap.set(db, depth + 1);
  try {
    const result = fn();
    db.exec(`RELEASE SAVEPOINT ${savepoint}`);
    txDepthMap.set(db, depth);
    return result;
  } catch (error) {
    try {
      db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      db.exec(`RELEASE SAVEPOINT ${savepoint}`);
    } finally {
      txDepthMap.set(db, depth);
    }
    throw error;
  }
}

export function queryOne<T>(
  db: DatabaseSync,
  sql: string,
  ...params: SQLInputValue[]
): T | undefined {
  return db.prepare(sql).get(...params) as unknown as T | undefined;
}

export function queryAll<T>(
  db: DatabaseSync,
  sql: string,
  ...params: SQLInputValue[]
): T[] {
  return db.prepare(sql).all(...params) as unknown as T[];
}
