import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';

export const CATEGORIES = [
  ['education', 'Образование'], ['technology', 'Технологии'], ['lifestyle', 'Образ жизни'],
  ['work', 'Работа'], ['entertainment', 'Развлечения'], ['other', 'Другое'],
];
export const defaultRating = title => ({ labels: ['1', '2', '3', '4', '5'], rows: [title] });

// Each migration runs once inside a transaction and is recorded in schema_migrations.
// Version 1 is the schema of the first release (practicals 1–8) including its additive fixes;
// version 2 is the normalized project schema (practicals 9–14).
const migrations = [
  { version: 1, name: 'initial', up(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS surveys(id INTEGER PRIMARY KEY,owner_id INTEGER NOT NULL REFERENCES users(id),title TEXT NOT NULL,description TEXT NOT NULL,category TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('draft','published','closed')),created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS questions(id INTEGER PRIMARY KEY,survey_id INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,title TEXT NOT NULL,type TEXT NOT NULL CHECK(type IN ('radio','checkbox','text','textarea','rating')),required INTEGER NOT NULL,position INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS options(id INTEGER PRIMARY KEY,question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,label TEXT NOT NULL,position INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS responses(id INTEGER PRIMARY KEY,survey_id INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS answers(id INTEGER PRIMARY KEY,response_id INTEGER NOT NULL REFERENCES responses(id) ON DELETE CASCADE,question_id INTEGER NOT NULL REFERENCES questions(id),value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS responses_survey ON responses(survey_id);`);
    if (!db.prepare('PRAGMA table_info(questions)').all().some(c => c.name === 'rating_config')) db.exec('ALTER TABLE questions ADD COLUMN rating_config TEXT');
    db.exec("UPDATE questions SET type='textarea' WHERE type='text'");
  } },
  { version: 2, name: 'normalized-schema', up(db) {
    // Read legacy JSON columns before the tables holding them are rebuilt.
    const legacyQuestions = db.prepare('SELECT id,title,type,rating_config FROM questions').all();
    const legacyAnswers = db.prepare('SELECT id,response_id,question_id,value FROM answers ORDER BY id').all();
    db.exec(`DROP INDEX IF EXISTS surveys_catalog; DROP INDEX IF EXISTS surveys_owner; DROP INDEX IF EXISTS questions_survey;
DROP INDEX IF EXISTS options_question; DROP INDEX IF EXISTS answers_response; DROP INDEX IF EXISTS answers_question;
CREATE TABLE categories(id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE CHECK(slug GLOB '[a-z]*'), name TEXT NOT NULL UNIQUE CHECK(length(name) BETWEEN 1 AND 60), position INTEGER NOT NULL);`);
    const addCategory = db.prepare('INSERT INTO categories(slug,name,position) VALUES(?,?,?)');
    CATEGORIES.forEach(([slug, name], i) => addCategory.run(slug, name, i));
    db.exec(`CREATE TABLE surveys_v2(
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 160),
  search_title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 2000),
  status TEXT NOT NULL CHECK(status IN ('draft','published','closed')),
  response_count INTEGER NOT NULL DEFAULT 0 CHECK(response_count >= 0),
  created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
INSERT INTO surveys_v2(id,owner_id,category_id,title,search_title,description,status,response_count,created,updated)
  SELECT s.id,s.owner_id,COALESCE(c.id,(SELECT id FROM categories WHERE slug='other')),s.title,ru_lower(s.title),s.description,s.status,
    (SELECT COUNT(*) FROM responses r WHERE r.survey_id=s.id),s.created,s.created
  FROM surveys s LEFT JOIN categories c ON c.name=s.category;
DROP TABLE surveys; ALTER TABLE surveys_v2 RENAME TO surveys;
CREATE TABLE questions_v2(
  id INTEGER PRIMARY KEY,
  survey_id INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 500),
  type TEXT NOT NULL CHECK(type IN ('radio','checkbox','textarea','rating')),
  required INTEGER NOT NULL CHECK(required IN (0,1)),
  position INTEGER NOT NULL CHECK(position >= 0),
  UNIQUE(survey_id,position));
INSERT INTO questions_v2 SELECT id,survey_id,title,type,required<>0,position FROM questions;
DROP TABLE questions; ALTER TABLE questions_v2 RENAME TO questions;
CREATE TABLE options_v2(
  id INTEGER PRIMARY KEY,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 300),
  position INTEGER NOT NULL CHECK(position >= 0),
  UNIQUE(question_id,position));
INSERT INTO options_v2 SELECT id,question_id,label,position FROM options;
DROP TABLE options; ALTER TABLE options_v2 RENAME TO options;
CREATE TABLE scale_points(
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  value INTEGER NOT NULL CHECK(value BETWEEN 1 AND 10),
  label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 80),
  PRIMARY KEY(question_id,value), UNIQUE(question_id,label)) WITHOUT ROWID;
CREATE TABLE rating_rows(
  id INTEGER PRIMARY KEY,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 300),
  position INTEGER NOT NULL CHECK(position >= 0),
  UNIQUE(question_id,position));
CREATE TABLE answers_v2(
  id INTEGER PRIMARY KEY,
  response_id INTEGER NOT NULL REFERENCES responses(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  text TEXT CHECK(text IS NULL OR length(text) BETWEEN 1 AND 5000),
  UNIQUE(response_id,question_id));`);
    const addPoint = db.prepare('INSERT INTO scale_points(question_id,value,label) VALUES(?,?,?)');
    const addRow = db.prepare('INSERT INTO rating_rows(question_id,label,position) VALUES(?,?,?)');
    const questions = new Map();
    for (const q of legacyQuestions) {
      const item = { type: q.type, rows: [], options: new Set() };
      if (q.type === 'rating') {
        const config = q.rating_config ? JSON.parse(q.rating_config) : defaultRating(q.title);
        config.labels.forEach((label, i) => addPoint.run(q.id, i + 1, label));
        item.rows = config.rows.map((label, i) => Number(addRow.run(q.id, label, i).lastInsertRowid));
      }
      questions.set(q.id, item);
    }
    for (const o of db.prepare('SELECT id,question_id FROM options').all()) questions.get(o.question_id)?.options.add(o.id);
    db.exec(`CREATE TABLE answer_options(
  answer_id INTEGER NOT NULL REFERENCES answers(id) ON DELETE CASCADE,
  option_id INTEGER NOT NULL REFERENCES options(id) ON DELETE CASCADE,
  PRIMARY KEY(answer_id,option_id)) WITHOUT ROWID;
CREATE TABLE answer_scores(
  answer_id INTEGER NOT NULL REFERENCES answers(id) ON DELETE CASCADE,
  row_id INTEGER NOT NULL REFERENCES rating_rows(id) ON DELETE CASCADE,
  value INTEGER NOT NULL CHECK(value BETWEEN 1 AND 10),
  PRIMARY KEY(answer_id,row_id)) WITHOUT ROWID;`);
    const addAnswer = db.prepare('INSERT INTO answers_v2(id,response_id,question_id,text) VALUES(?,?,?,?)');
    const addChoice = db.prepare('INSERT INTO answer_options(answer_id,option_id) VALUES(?,?)');
    const addScore = db.prepare('INSERT INTO answer_scores(answer_id,row_id,value) VALUES(?,?,?)');
    for (const a of legacyAnswers) {
      const q = questions.get(a.question_id); if (!q) continue;
      const value = JSON.parse(a.value);
      if (q.type === 'textarea') { if (typeof value === 'string' && value.trim()) addAnswer.run(a.id, a.response_id, a.question_id, value.slice(0, 5000)); continue; }
      if (q.type === 'rating') {
        // A bare number is the single-row 1–5 rating of the first release.
        const scores = Object.entries(typeof value === 'number' ? { 0: value } : value ?? {})
          .filter(([i, v]) => q.rows[i] && Number.isInteger(v) && v >= 1 && v <= 10);
        if (!scores.length) continue;
        addAnswer.run(a.id, a.response_id, a.question_id, null);
        for (const [i, v] of scores) addScore.run(a.id, q.rows[i], v);
        continue;
      }
      const chosen = (Array.isArray(value) ? value : [value]).filter(id => q.options.has(id));
      if (!chosen.length) continue;
      addAnswer.run(a.id, a.response_id, a.question_id, null);
      for (const id of new Set(chosen)) addChoice.run(a.id, id);
    }
    db.exec(`DROP TABLE answers; ALTER TABLE answers_v2 RENAME TO answers;
ALTER TABLE users ADD COLUMN failed_logins INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN locked_until INTEGER;
CREATE TABLE api_tokens(
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  token_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  last_used INTEGER);
CREATE TABLE api_token_scopes(
  token_id INTEGER NOT NULL REFERENCES api_tokens(id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK(scope IN ('surveys:read','surveys:write','results:read')),
  PRIMARY KEY(token_id,scope)) WITHOUT ROWID;
CREATE TABLE audit_log(
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  detail TEXT,
  created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TRIGGER responses_count_insert AFTER INSERT ON responses BEGIN
  UPDATE surveys SET response_count=response_count+1 WHERE id=NEW.survey_id; END;
CREATE TRIGGER responses_count_delete AFTER DELETE ON responses BEGIN
  UPDATE surveys SET response_count=response_count-1 WHERE id=OLD.survey_id; END;
CREATE INDEX surveys_status_created ON surveys(status,created,id);
CREATE INDEX surveys_status_category ON surveys(status,category_id,created);
CREATE INDEX surveys_status_popular ON surveys(status,response_count);
CREATE INDEX surveys_owner ON surveys(owner_id,created);
CREATE INDEX answers_question ON answers(question_id);
CREATE INDEX answer_options_option ON answer_options(option_id);
CREATE INDEX answer_scores_row ON answer_scores(row_id,value);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX api_tokens_user ON api_tokens(user_id);
CREATE INDEX audit_user ON audit_log(user_id,id);`);
  } },
  // Version 3: roles and moderation, collection rules (deadline, limit, repeat protection), purpose of collection.
  { version: 3, name: 'roles-and-collection-rules', up(db) {
    db.exec(`ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','admin'));
ALTER TABLE users ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0 CHECK(blocked IN (0,1));
ALTER TABLE users ADD COLUMN created TEXT;
ALTER TABLE surveys ADD COLUMN purpose TEXT NOT NULL DEFAULT '' CHECK(length(purpose) <= 500);
ALTER TABLE surveys ADD COLUMN response_mode TEXT NOT NULL DEFAULT 'anonymous' CHECK(response_mode IN ('anonymous','browser','account'));
ALTER TABLE surveys ADD COLUMN closes_at TEXT;
ALTER TABLE surveys ADD COLUMN max_responses INTEGER CHECK(max_responses IS NULL OR max_responses BETWEEN 1 AND 100000);
ALTER TABLE surveys ADD COLUMN hidden_reason TEXT CHECK(hidden_reason IS NULL OR length(hidden_reason) BETWEEN 1 AND 300);
-- Who has already answered, kept apart from responses: no timestamp and no response id, so a claim
-- cannot be matched to the answers it belongs to.
CREATE TABLE response_claims(
  survey_id INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  respondent TEXT NOT NULL,
  PRIMARY KEY(survey_id,respondent)) WITHOUT ROWID;
CREATE INDEX users_role ON users(role,blocked);`);
  } },
  // Version 4: richer survey items — new types, hints, "other" answers, choice limits, shuffling,
  // page sections and conditional display. The type CHECK changes, so questions is rebuilt.
  { version: 4, name: 'survey-builder', up(db) {
    db.exec(`CREATE TABLE questions_v4(
  id INTEGER PRIMARY KEY,
  survey_id INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 500),
  hint TEXT NOT NULL DEFAULT '' CHECK(length(hint) <= 300),
  type TEXT NOT NULL CHECK(type IN ('radio','checkbox','select','textarea','short','scale','rating','section')),
  required INTEGER NOT NULL CHECK(required IN (0,1)),
  position INTEGER NOT NULL CHECK(position >= 0),
  allow_other INTEGER NOT NULL DEFAULT 0 CHECK(allow_other IN (0,1)),
  shuffle INTEGER NOT NULL DEFAULT 0 CHECK(shuffle IN (0,1)),
  min_choices INTEGER CHECK(min_choices IS NULL OR min_choices >= 1),
  max_choices INTEGER CHECK(max_choices IS NULL OR max_choices >= 1),
  format TEXT CHECK(format IS NULL OR format IN ('text','number','email','date')),
  min_value REAL,
  max_value REAL,
  min_label TEXT CHECK(min_label IS NULL OR length(min_label) <= 80),
  max_label TEXT CHECK(max_label IS NULL OR length(max_label) <= 80),
  show_if_option_id INTEGER REFERENCES options(id) ON DELETE SET NULL,
  UNIQUE(survey_id,position),
  CHECK(min_choices IS NULL OR max_choices IS NULL OR min_choices <= max_choices),
  CHECK(min_value IS NULL OR max_value IS NULL OR min_value < max_value),
  CHECK(type <> 'section' OR required = 0));
INSERT INTO questions_v4(id,survey_id,title,type,required,position) SELECT id,survey_id,title,type,required,position FROM questions;
DROP TABLE questions; ALTER TABLE questions_v4 RENAME TO questions;
CREATE INDEX questions_condition ON questions(show_if_option_id);
ALTER TABLE answers ADD COLUMN number REAL;
ALTER TABLE surveys ADD COLUMN thanks_message TEXT NOT NULL DEFAULT '' CHECK(length(thanks_message) <= 500);
ALTER TABLE surveys ADD COLUMN public_results INTEGER NOT NULL DEFAULT 0 CHECK(public_results IN (0,1));`);
  } },
  // Version 5: results_version grows with every questionnaire added or deleted. It keys the cache of computed
  // results; response_count alone cannot, because deleting the newest questionnaire and adding another gives the
  // same count and even the same id (rowids are reused).
  { version: 5, name: 'results-version', up(db) {
    db.exec(`ALTER TABLE surveys ADD COLUMN results_version INTEGER NOT NULL DEFAULT 0;
DROP TRIGGER responses_count_insert; DROP TRIGGER responses_count_delete;
CREATE TRIGGER responses_count_insert AFTER INSERT ON responses BEGIN
  UPDATE surveys SET response_count=response_count+1,results_version=results_version+1 WHERE id=NEW.survey_id; END;
CREATE TRIGGER responses_count_delete AFTER DELETE ON responses BEGIN
  UPDATE surveys SET response_count=response_count-1,results_version=results_version+1 WHERE id=OLD.survey_id; END;`);
  } },
  { version: 6, name: 'feedback-and-analytics', up(db) {
    db.exec(`ALTER TABLE surveys ADD COLUMN results_identity TEXT NOT NULL DEFAULT '';
UPDATE surveys SET results_identity=lower(hex(randomblob(16)));
CREATE TRIGGER survey_results_identity AFTER INSERT ON surveys BEGIN
  UPDATE surveys SET results_identity=lower(hex(randomblob(16))) WHERE id=NEW.id;
END;
CREATE TABLE feedback(
  id INTEGER PRIMARY KEY, type TEXT NOT NULL CHECK(type IN ('bug','complaint','suggestion','feature')),
  message TEXT NOT NULL CHECK(length(message) BETWEEN 10 AND 2000),
  created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX feedback_type_id ON feedback(type,id);
CREATE TABLE analytics_sessions(
  id TEXT PRIMARY KEY, device TEXT NOT NULL CHECK(device IN ('desktop','tablet','mobile')),
  duration INTEGER NOT NULL CHECK(duration BETWEEN 0 AND 43200),
  updated INTEGER NOT NULL
);
CREATE INDEX analytics_sessions_updated ON analytics_sessions(updated);
CREATE TABLE analytics_events(
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('view','action','error')),
  screen TEXT NOT NULL, action TEXT, recorded INTEGER NOT NULL
);
CREATE INDEX analytics_events_recorded ON analytics_events(recorded);`);
  } },
];
export const SCHEMA_VERSION = migrations.at(-1).version;

function migrate(db, path) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,applied TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)');
  const done = new Set(db.prepare('SELECT version FROM schema_migrations').all().map(r => r.version));
  const pending = migrations.filter(m => !done.has(m.version));
  if (!pending.length) return;
  // Snapshot an existing database before rebuilding tables; a fresh database has nothing to lose.
  const hasData = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").get();
  if (hasData && path !== ':memory:') {
    const dir = join(dirname(path), 'backups'); mkdirSync(dir, { recursive: true });
    const target = join(dir, `${basename(path, '.db')}-before-schema-v${pending.at(-1).version}-${Date.now()}.db`);
    if (!existsSync(target)) db.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
  }
  for (const m of pending) {
    db.exec('PRAGMA foreign_keys=OFF'); // Table rebuilds require it; the check below restores the guarantee.
    db.exec('BEGIN IMMEDIATE');
    try {
      m.up(db);
      const broken = db.prepare('PRAGMA foreign_key_check').all();
      if (broken.length) throw new Error(`Migration ${m.version} broke ${broken.length} foreign keys`);
      db.prepare('INSERT INTO schema_migrations(version,name) VALUES(?,?)').run(m.version, m.name);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    finally { db.exec('PRAGMA foreign_keys=ON'); }
  }
}

const CHECKPOINT_PAGES = 8000;
export function openDatabase(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // WAL + synchronous=NORMAL: a commit appends to the write-ahead log without an fsync, and the log is synced at
  // checkpoints. node:sqlite is synchronous, so in DELETE mode every commit's fsyncs stalled the whole event loop
  // (~170 ms per answer on Windows, see docs/PERFORMANCE.md). A crash can lose the last commits, never consistency.
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  // The automatic checkpoint is a safety net only (8000 pages ≈ 32 MB of log): store.js checkpoints from a worker thread.
  if (path !== ':memory:') db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=${CHECKPOINT_PAGES};`);
  // SQLite lower() only folds ASCII; this backfills surveys.search_title for Cyrillic titles.
  db.function('ru_lower', { deterministic: true }, v => v == null ? null : String(v).toLocaleLowerCase('ru'));
  migrate(db, path);
  return db;
}
