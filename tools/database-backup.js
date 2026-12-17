import { DatabaseSync } from 'node:sqlite';
import { existsSync, linkSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function verifyDatabase(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const checks = db.prepare('PRAGMA integrity_check').all();
    if (db.prepare('PRAGMA page_count').get().page_count === 0 ||
        checks.length !== 1 || checks[0].integrity_check !== 'ok' ||
        db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Копия БД не прошла проверку целостности.');
  } finally {
    db.close();
  }
}

export function transferDatabase(mode, source, target) {
  if (!['backup', 'restore'].includes(mode)) throw new Error('Неизвестный режим.');
  if ([target, target + '-wal', target + '-shm'].some(existsSync)) throw new Error('Целевой файл или его журнал уже существует.');
  const temp = target + '.' + randomUUID() + '.tmp';
  try {
    if (mode === 'restore') verifyDatabase(source);
    const db = new DatabaseSync(source, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout=5000');
      db.prepare('VACUUM INTO ?').run(temp);
    } finally {
      db.close();
    }
    verifyDatabase(temp);
    linkSync(temp, target);
  } finally {
    for (const path of [temp, temp + '-wal', temp + '-shm']) {
      if (existsSync(path)) unlinkSync(path);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , mode, source, target] = process.argv;
  if (!source || (mode !== 'verify' && !target)) {
    console.error('Использование: node tools/database-backup.js backup|restore SOURCE TARGET или verify SOURCE');
    process.exitCode = 1;
  } else if (mode === 'verify') verifyDatabase(source);
  else transferDatabase(mode, source, target);
}
