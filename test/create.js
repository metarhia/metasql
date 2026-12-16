'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsp = require('node:fs').promises;
const os = require('node:os');
const path = require('node:path');
const metasql = require('..');

test('Create structure', async () => {
  const dir = process.cwd();
  const schemaPath = path.join(dir, 'node_modules/metadomain/schemas');
  try {
    await metasql.create(schemaPath, './');
    await fsp.unlink('./database.d.ts');
    const expect = await fsp.readFile('test/sql/expect.sql', 'utf8');
    const database = await fsp.readFile('./database.sql', 'utf8');
    assert.strictEqual(database, expect);
    await fsp.unlink('./database.sql');
  } catch (err) {
    assert.fail(`Test failed with error: ${err.message}`);
  }
});

test('Create structure: delayed keys and escaping', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'metasql-'));
  const schemas = {
    '.database': `({ name: 'test', version: 1, driver: 'pg' })`,
    Account: `({ Entity: {}, company: 'Company' })`,
    Company: `({
      Entity: {},
      name: { type: 'string', default: "it's" },
      owner: 'Account',
      manager: 'Account',
    })`,
  };
  try {
    for (const [name, source] of Object.entries(schemas)) {
      await fsp.writeFile(path.join(dir, `${name}.js`), source);
    }
    await metasql.create(dir);
    const sql = await fsp.readFile(path.join(dir, 'database.sql'), 'utf8');
    assert.ok(sql.includes('"fkCompanyOwner"'));
    assert.ok(sql.includes('"fkCompanyManager"'));
    assert.ok(sql.includes(`DEFAULT 'it''s'`));
  } finally {
    await fsp.rm(dir, { recursive: true });
  }
});
