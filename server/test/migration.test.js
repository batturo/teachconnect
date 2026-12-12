process.env.NODE_ENV = 'test';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

test('a database from before "Our Faculty" gains the vacancy-to-position link', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'tc-mig-')), 'old.db');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE vacancies (
    id INTEGER PRIMARY KEY, school_id INTEGER NOT NULL, title TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '', min_level INTEGER NOT NULL DEFAULT 0, teaching_qual TEXT NOT NULL DEFAULT '',
    qualifications_note TEXT NOT NULL DEFAULT '', min_exp_years REAL NOT NULL DEFAULT 0, experience_note TEXT NOT NULL DEFAULT '',
    salary_min INTEGER, salary_max INTEGER, schedule TEXT NOT NULL DEFAULT '', perks TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, verified_at TEXT NOT NULL, reminder_at TEXT);
    INSERT INTO vacancies (school_id, title, created_at, verified_at) VALUES (1, 'Old vacancy', 'x', 'x');
    CREATE TABLE orgs (user_id INTEGER PRIMARY KEY, name TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '',
      lat REAL, lng REAL, mobile TEXT NOT NULL DEFAULT '', website TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
      affiliation_body TEXT NOT NULL DEFAULT '', affiliation_no TEXT NOT NULL DEFAULT '');
    INSERT INTO orgs (user_id, name) VALUES (1, 'Existing School');`);
  old.close();

  process.env.DB_PATH = file;
  const { all, openDb, closeDb } = await import('../src/db.js');
  const cols = all('PRAGMA table_info(vacancies)').map((c) => c.name);
  assert.ok(cols.includes('position_id'));
  assert.equal(all('SELECT title, position_id FROM vacancies')[0].position_id, null);
  // Organisations from before approvals existed stay online.
  assert.equal(all('SELECT approval_status FROM orgs')[0].approval_status, 'approved');
  // Opening again is harmless.
  closeDb(); openDb();
  assert.equal(all('SELECT COUNT(*) AS n FROM positions')[0].n, 0);
});
