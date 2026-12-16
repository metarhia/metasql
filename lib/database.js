'use strict';

const { Pool, escapeIdentifier, escapeLiteral } = require('pg');

const OPERATORS = ['>=', '<=', '<>', '>', '<'];

const removePadding = (s) => {
  const chunks = s.split('\n').map((d) => d.trim());
  return chunks.join('\n');
};

const toList = (field) => (typeof field === 'string' ? [field] : field);

const toIdentifiers = (names) => {
  let list = '';
  for (const name of names) {
    if (list) list += ', ';
    list += escapeIdentifier(name);
  }
  return list;
};

const firstValue = (row) => (row ? Object.values(row)[0] : undefined);

// Empty record would produce invalid SQL like `WHERE ` or `SET `
const definedKeys = (record, role) => {
  if (!record || typeof record !== 'object') {
    throw new TypeError(`${role} must be a non-null object`);
  }
  const keys = [];
  for (const key of Object.keys(record)) {
    if (record[key] !== undefined) keys.push(key);
  }
  if (keys.length === 0) {
    throw new TypeError(`${role} must have at least one defined field`);
  }
  return keys;
};

const whereValue = (value) => {
  if (typeof value === 'string') {
    for (const op of OPERATORS) {
      if (value.startsWith(op)) return [op, value.substring(op.length)];
    }
    if (value.includes('*') || value.includes('?')) {
      const mask = value.replace(/\*/g, '%').replace(/\?/g, '_');
      return ['LIKE', mask];
    }
  }
  if (Array.isArray(value)) return ['= ANY', value];
  return ['=', value];
};

const buildFields = (fields) => {
  if (fields[0] === '*') return '*';
  let list = '';
  for (const field of fields) {
    if (list) list += ', ';
    list += field.includes('(') ? field : escapeIdentifier(field);
  }
  return list;
};

// Functions below append values to `args` and refer to them by position

const buildParam = (value, args) => `$${args.push(value)}`;

const buildWhere = (conditions, args) => {
  if (conditions.length === 0) throw new TypeError('Conditions are required');
  let clause = '';
  for (const where of conditions) {
    if (clause) clause += ' OR ';
    let conjunction = '';
    for (const key of definedKeys(where, 'Condition')) {
      const [operator, value] = whereValue(where[key]);
      const param = buildParam(value, args);
      const operand = Array.isArray(value) ? `(${param})` : param;
      if (conjunction) conjunction += ' AND ';
      conjunction += `${escapeIdentifier(key)} ${operator} ${operand}`;
    }
    clause += conjunction;
  }
  return clause;
};

const buildSet = (delta, args) => {
  let clause = '';
  for (const key of definedKeys(delta, 'Delta')) {
    if (clause) clause += ', ';
    clause += `${escapeIdentifier(key)} = ${buildParam(delta[key], args)}`;
  }
  return clause;
};

// Async to turn errors from `prepare` into rejections
const execute = async (command) => {
  const { sql, args } = command.prepare();
  const { rows } = await command.db.query(sql, args);
  return rows;
};

class Command {
  constructor(db) {
    this.db = db;
    this.options = {};
  }

  then(resolve, reject) {
    return execute(this).then(resolve, reject);
  }

  catch(reject) {
    return this.then(null, reject);
  }

  toString() {
    const { sql, args } = this.prepare();
    return sql.replace(/\$(\d+)/g, (param, index) => `"${args[index - 1]}"`);
  }
}

class Query extends Command {
  constructor(db, table, fields, ...where) {
    super(db);
    this.table = table;
    this.fields = toList(fields);
    this.where = where;
  }

  order(field) {
    if (this.options.desc) Reflect.deleteProperty(this.options, 'desc');
    this.options.order = toList(field);
    return this;
  }

  desc(field) {
    if (this.options.order) Reflect.deleteProperty(this.options, 'order');
    this.options.desc = toList(field);
    return this;
  }

  limit(count) {
    this.options.limit = count;
    return this;
  }

  offset(count) {
    this.options.offset = count;
    return this;
  }

  prepare() {
    const args = [];
    const { table, fields, where, options } = this;
    const { order, desc, limit, offset } = options;
    const names = buildFields(fields);
    let sql = `SELECT ${names} FROM ${escapeIdentifier(table)}`;
    if (where.length > 0) sql += ` WHERE ${buildWhere(where, args)}`;
    if (order) sql += ` ORDER BY ${toIdentifiers(order)}`;
    if (desc) sql += ` ORDER BY ${toIdentifiers(desc)} DESC`;
    if (limit !== undefined) sql += ` LIMIT ${buildParam(limit, args)}`;
    if (offset !== undefined) sql += ` OFFSET ${buildParam(offset, args)}`;
    return { sql, args };
  }

  toObject() {
    return {
      table: this.table,
      fields: [...this.fields],
      where: this.where.map((cond) => ({ ...cond })),
      options: this.options,
    };
  }

  static from(db, metadata) {
    const { table, fields, where = [], options } = metadata;
    const conditions = where.map((cond) => ({ ...cond }));
    const query = new Query(db, table, fields, ...conditions);
    Object.assign(query.options, options);
    return query;
  }
}

class Modify extends Command {
  constructor(db, sql, args) {
    super(db);
    this.sql = sql;
    this.args = args;
  }

  returning(field) {
    this.options.returning = toList(field);
    return this;
  }

  prepare() {
    const { returning = ['*'] } = this.options;
    const fields = returning[0] === '*' ? '*' : toIdentifiers(returning);
    return { sql: `${this.sql} RETURNING ${fields}`, args: this.args };
  }

  toObject() {
    return {
      sql: this.sql,
      args: [...this.args],
      options: this.options,
    };
  }

  static from(db, metadata) {
    const { sql, args, options } = metadata;
    const modify = new Modify(db, sql, args);
    Object.assign(modify.options, options);
    return modify;
  }
}

class Statement {
  constructor(db, sql, keys) {
    this.db = db;
    this.sql = sql;
    this.keys = keys;
  }

  async rows(params = {}) {
    const args = this.keys.map((key) => {
      const named = typeof key === 'string' && Object.hasOwn(params, key);
      return named ? params[key] : key;
    });
    const { rows } = await this.db.query(this.sql, args);
    return rows;
  }

  async row(params = {}) {
    const rows = await this.rows(params);
    if (rows.length < 1) return null;
    return rows[0];
  }

  async scalar(params = {}) {
    const row = await this.row(params);
    return firstValue(row);
  }

  async col(field, params = {}) {
    const column = [];
    const rows = await this.rows(params);
    for (const row of rows) column.push(row[field]);
    return column;
  }

  async count(params = {}) {
    const count = await this.scalar(params);
    return count === undefined ? 0 : parseInt(count, 10);
  }

  async dict(keyField, valField, params = {}) {
    const dictionary = {};
    const rows = await this.rows(params);
    for (const row of rows) {
      const key = row[keyField];
      const val = row[valField];
      dictionary[key] = val;
    }
    return dictionary;
  }
}

class Database {
  constructor(options) {
    this.pool = new Pool(options);
    this.console = options.console || options.logger || console;
    this.model = options.model || null;
  }

  query(sql, values) {
    // Optional call skips message building if there is no `debug` method
    this.console.debug?.(`${sql}\t[${values ? values.join(',') : ''}]`);
    return this.pool.query(sql, values).catch((error) => {
      error.dbStack = error.stack;
      Error.captureStackTrace(error);
      throw error;
    });
  }

  register(name, fields, params, data) {
    const entity = escapeLiteral(name);
    const sql = [
      'WITH "Reg" AS (',
      '  INSERT INTO "Identifier" ("entityId")',
      `  VALUES ((SELECT "id" FROM "Entity" WHERE "name" = ${entity}))`,
      '  RETURNING lastval() AS "id"',
      ')',
      `INSERT INTO ${escapeIdentifier(name)} ("id", ${fields})`,
      `SELECT "Reg"."id", ${params}`,
      'FROM "Reg"',
    ];
    return new Modify(this, sql.join('\n'), data);
  }

  sql(strings, ...keys) {
    const chunks = [removePadding(strings[0].trim())];
    for (let i = 1; i <= keys.length; i++) {
      chunks.push(`$${i}`, removePadding(strings[i]));
    }
    const expression = chunks.join(' ');
    return new Statement(this, expression, keys);
  }

  insert(table, record) {
    const keys = definedKeys(record, 'Record');
    const args = [];
    const fields = toIdentifiers(keys);
    let params = '';
    for (const key of keys) {
      if (params) params += ', ';
      params += buildParam(record[key], args);
    }
    const entity = this.model?.entities.get(table);
    if (entity?.kind === 'registry') {
      return this.register(table, fields, params, args);
    }
    const target = escapeIdentifier(table);
    const sql = `INSERT INTO ${target} (${fields}) VALUES (${params})`;
    return new Modify(this, sql, args);
  }

  select(table, fields = ['*'], ...conditions) {
    if (typeof fields === 'string' || Array.isArray(fields)) {
      return new Query(this, table, fields, ...conditions);
    }
    return new Query(this, table, ['*'], fields, ...conditions);
  }

  async row(table, fields, ...conditions) {
    const rows = await this.select(table, fields, ...conditions).limit(1);
    if (rows.length < 1) return null;
    return rows[0];
  }

  async scalar(table, field, ...conditions) {
    const row = await this.row(table, field, ...conditions);
    return firstValue(row);
  }

  async col(table, field, ...conditions) {
    const column = [];
    const rows = await this.select(table, field, ...conditions);
    for (const row of rows) column.push(row[field]);
    return column;
  }

  async count(table, ...conditions) {
    const count = await this.scalar(table, 'count(*)', ...conditions);
    return parseInt(count, 10);
  }

  async dict(table, fields, ...conditions) {
    const [keyField, valField] = fields;
    const obj = Object.create(null);
    const rows = await this.select(table, fields, ...conditions);
    for (const row of rows) obj[row[keyField]] = row[valField];
    return obj;
  }

  delete(table, ...conditions) {
    const args = [];
    const where = buildWhere(conditions, args);
    const sql = `DELETE FROM ${escapeIdentifier(table)} WHERE ${where}`;
    return new Modify(this, sql, args);
  }

  update(table, delta, ...conditions) {
    const args = [];
    const assignments = buildSet(delta, args);
    const where = buildWhere(conditions, args);
    const target = escapeIdentifier(table);
    const sql = `UPDATE ${target} SET ${assignments} WHERE ${where}`;
    return new Modify(this, sql, args);
  }

  close() {
    return this.pool.end();
  }
}

module.exports = { Database, Query, Modify, Statement };
