// Tool schemas as the model sees them, and the argument check.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { simplifiedSchema, fullSchema, renderSchema, checkArgs, describeIssues, listFromString } from '../src/schema.js';

const schema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  properties: {
    upn: { type: 'string', minLength: 1, description: 'the user' },
    groups: { type: 'array', items: { type: 'string' } },
    n: { type: 'integer', minimum: 1 },
    kind: { type: 'string', enum: ['a', 'b'] },
    opts: { type: 'object', properties: { deep: { type: 'boolean' } } },
    ids: { $ref: '#/definitions/x/properties/groups', description: 'ids' },
  },
  required: ['upn', 'missing'],
  definitions: {},
};

test('simplified rendering: five types, descriptions and required only', () => {
  assert.deepEqual(simplifiedSchema(schema), {
    type: 'object',
    properties: {
      upn: { type: 'string', description: 'the user' },
      groups: { type: 'array' },
      n: { type: 'number' },
      kind: { type: 'string' },
      opts: { type: 'object', properties: {}, additionalProperties: true },
      ids: { type: 'string', description: 'ids' },
    },
    required: ['upn'],
    additionalProperties: false,
    $schema: 'http://json-schema.org/draft-07/schema#',
  });
  assert.deepEqual(simplifiedSchema(undefined).properties, {});
});

test('full rendering keeps what is declared, resolves $ref, drops $schema and definitions', () => {
  const s = fullSchema(schema);
  assert.equal(s.$schema, undefined);
  assert.equal(s.definitions, undefined);
  assert.deepEqual(s.properties.kind, { type: 'string', enum: ['a', 'b'] });
  assert.deepEqual(s.properties.ids, { type: 'array', items: { type: 'string' }, description: 'ids' });
  assert.ok(!JSON.stringify(s).includes('$ref'));
  assert.deepEqual(fullSchema({ type: 'object', properties: { y: { $ref: '#/nowhere', description: 'd' } } }).properties.y, { description: 'd' });
  assert.deepEqual(renderSchema(schema), s);
  assert.deepEqual(renderSchema(schema, 'simplified'), simplifiedSchema(schema));
});

test('argument check: zod wording, list repair, unknown keys dropped', () => {
  const s = fullSchema(schema);
  assert.deepEqual(checkArgs({ upn: 'x', groups: 'A, B', extra: 1 }, { ...s, required: ['upn'] }), { args: { upn: 'x', groups: ['A', 'B'] }, issues: [] });
  assert.equal(describeIssues(checkArgs({ upn: 42 }, s).issues), 'missing: Required; upn: Expected string, received number');
  assert.equal(describeIssues(checkArgs({ upn: 'x', missing: 1, n: 1.5 }, s).issues), 'n: Expected integer, received float');
  assert.equal(describeIssues(checkArgs({ upn: 'x', missing: 1, kind: 'c' }, s).issues), "kind: Invalid enum value. Expected 'a' | 'b', received 'c'");
  assert.equal(describeIssues(checkArgs({ upn: '', missing: 1 }, s).issues), 'upn: String must contain at least 1 character(s)');
  assert.equal(describeIssues(checkArgs({ upn: null, missing: 1 }, s).issues), 'upn: Expected string, received null');
  assert.equal(describeIssues(checkArgs({ upn: 'x', missing: 1, opts: { deep: 'yes' } }, s).issues), 'opts.deep: Expected boolean, received string');
  assert.equal(describeIssues(checkArgs('nope', s).issues), '(root): Expected object, received string');
});

test('a blank value for an optional field its schema refuses is dropped; a required one is still an issue', () => {
  const s = {
    type: 'object',
    properties: {
      deviceName: { type: 'string', minLength: 1 },
      scope: { type: 'string', enum: ['quick', 'full'] },
      tokenId: { type: 'string', minLength: 1 },
      note: { type: 'string' },
    },
    required: ['deviceName'],
  };
  assert.deepEqual(checkArgs({ deviceName: 'PC1', scope: '', tokenId: '', note: '' }, s),
    { args: { deviceName: 'PC1', note: '' }, issues: [] }, 'a blank the field accepts is kept as sent');
  assert.deepEqual(checkArgs({ deviceName: 'PC1', tokenId: '  ' }, s).args, { deviceName: 'PC1', tokenId: '  ' });
  assert.deepEqual(checkArgs({ deviceName: '', scope: 'quick' }, s).issues,
    [{ path: ['deviceName'], message: 'String must contain at least 1 character(s)' }]);
  assert.match(JSON.stringify(checkArgs({ deviceName: 'PC1', scope: 'fast' }, s).issues), /Invalid enum value/);
});

test('in simplified mode the check accepts what the simplified schema allows', () => {
  const full = fullSchema({ type: 'object', properties: { minutes: { type: 'integer', minimum: 10 } } });
  assert.equal(describeIssues(checkArgs({ minutes: 5 }, full).issues), 'minutes: Number must be greater than or equal to 10');
  assert.deepEqual(checkArgs({ minutes: 30.5 }, simplifiedSchema(full)), { args: { minutes: 30.5 }, issues: [] });
});

test('listFromString: a JSON array or a separated list in one string', () => {
  assert.deepEqual(listFromString('["A","B"]'), ['A', 'B']);
  assert.deepEqual(listFromString('A; B\nC'), ['A', 'B', 'C']);
  assert.deepEqual(listFromString("['A', 'B']"), ['A', 'B']);
  assert.deepEqual(listFromString(''), []);
  assert.deepEqual(listFromString(['x']), ['x']);
});
