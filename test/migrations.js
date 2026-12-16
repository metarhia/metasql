'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsp = require('node:fs').promises;
const os = require('node:os');
const path = require('node:path');
const metasql = require('..');

test('Migrations: generate', async () => {
  const dir = process.cwd();
  const schemaPath = path.join(dir, 'node_modules/metadomain/schemas');
  try {
    await metasql.generate(schemaPath);
  } catch (err) {
    assert.fail(`Test failed with error: ${err.message}`);
  }
});

test('Migrations: migrate', async () => {
  const connection = {
    host: process.env.POSTGRES_HOST || '127.0.0.1',
    port: 5432,
    database: 'metasql',
    user: 'marcus',
    password: 'marcus',
  };
  const database = { name: 'test', version: 2, driver: 'pg', connection };
  const files = {
    '.database.js': `(${JSON.stringify(database)})`,
    'migrations/2026-01-01-v1-up.sql': 'CREATE TABLE "Migrated" ("v1" int);',
    'migrations/2026-01-01-v1-dn.sql': 'INVALID SQL',
    'migrations/2026-01-02-v2-up.sql': 'INVALID SQL',
  };
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'metasql-'));
  const db = new metasql.Database({ ...connection, console: {} });
  try {
    await fsp.mkdir(path.join(dir, 'migrations'));
    for (const [name, data] of Object.entries(files)) {
      await fsp.writeFile(path.join(dir, name), data);
    }
    await metasql.migrate(dir, 1);
    const rows = await db.select('Migrated');
    assert.deepStrictEqual(rows, []);
    await db.query('DROP TABLE "Migrated"');
    const expected = { message: /syntax error/ };
    await assert.rejects(metasql.migrate(dir, 2), expected);
  } finally {
    await db.query('DROP TABLE IF EXISTS "Migrated"');
    await db.close();
    await fsp.rm(dir, { recursive: true });
  }
});
