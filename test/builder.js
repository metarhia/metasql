'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { Database, Query, Modify } = require('..');

// Pool is lazy, so these tests do not need a database connection
const db = new Database({ console: {} });

test('Builder: escape identifiers', () => {
  const name = 'a"b';
  const select = db.select(name, [name], { [name]: 1 }).order(name);
  assert.deepStrictEqual(select.prepare(), {
    sql: 'SELECT "a""b" FROM "a""b" WHERE "a""b" = $1 ORDER BY "a""b"',
    args: [1],
  });
  const insert = db.insert(name, { [name]: 1 }).returning(name);
  assert.deepStrictEqual(insert.prepare(), {
    sql: 'INSERT INTO "a""b" ("a""b") VALUES ($1) RETURNING "a""b"',
    args: [1],
  });
  const update = db.update(name, { [name]: 1 }, { [name]: 2 });
  assert.deepStrictEqual(update.prepare(), {
    sql: 'UPDATE "a""b" SET "a""b" = $1 WHERE "a""b" = $2 RETURNING *',
    args: [1, 2],
  });
  const remove = db.delete(name, { [name]: 1 });
  assert.deepStrictEqual(remove.prepare(), {
    sql: 'DELETE FROM "a""b" WHERE "a""b" = $1 RETURNING *',
    args: [1],
  });
});

test('Builder: operators, and/or', () => {
  const first = { a: '>=1', b: 'x*y?', c: undefined };
  const query = db.select('T', first, { d: [1, 2] });
  assert.deepStrictEqual(query.prepare(), {
    sql: 'SELECT * FROM "T" WHERE "a" >= $1 AND "b" LIKE $2 OR "d" = ANY ($3)',
    args: ['1', 'x%y_', [1, 2]],
  });
});

test('Builder: limit and offset are parameters', () => {
  const injection = '1; DROP TABLE "T"';
  const query = db.select('T', { a: 1 }).limit(injection).offset(0);
  assert.deepStrictEqual(query.prepare(), {
    sql: 'SELECT * FROM "T" WHERE "a" = $1 LIMIT $2 OFFSET $3',
    args: [1, injection, 0],
  });
});

test('Builder: field list as a string', () => {
  const { sql } = db.select('T', 'name').prepare();
  assert.strictEqual(sql, 'SELECT "name" FROM "T"');
});

test('Builder: update keeps value types', () => {
  const delta = { date: new Date(0), json: { a: 1 }, flag: false, none: null };
  const { args } = db.update('T', delta, { id: 1 }).prepare();
  assert.deepStrictEqual(args, [...Object.values(delta), 1]);
});

test('Builder: reject empty records and conditions', () => {
  const expected = { name: 'TypeError' };
  const empty = [null, {}, { id: undefined }];
  assert.throws(() => db.delete('T'), expected);
  assert.throws(() => db.update('T', { a: 1 }), expected);
  for (const record of empty) {
    assert.throws(() => db.insert('T', record), expected);
    assert.throws(() => db.update('T', record, { id: 1 }), expected);
    assert.throws(() => db.update('T', { a: 1 }, record), expected);
    assert.throws(() => db.delete('T', record), expected);
    assert.throws(() => db.delete('T', { id: 1 }, record), expected);
  }
});

test('Builder: toString with special patterns', () => {
  const record = {};
  for (let i = 1; i <= 11; i++) record[`f${i}`] = `v${i}`;
  const insert = db.insert('T', record).toString();
  assert.ok(insert.includes('"v1", "v2"'));
  assert.ok(insert.includes('"v10", "v11"'));
  const select = db.select('T', { a: '$2 $&', b: '$1' }).toString();
  const expected = 'SELECT * FROM "T" WHERE "a" = "$2 $&" AND "b" = "$1"';
  assert.strictEqual(select, expected);
});

test('Builder: from metadata', () => {
  const metadata = { table: 'T', fields: 'name', options: { limit: 1 } };
  const query = Query.from(db, metadata);
  assert.strictEqual(query.prepare().sql, 'SELECT "name" FROM "T" LIMIT $1');
  const modify = db.delete('T', { id: 1 }).returning('id');
  const copy = Modify.from(db, modify.toObject());
  assert.deepStrictEqual(copy.prepare(), modify.prepare());
});
