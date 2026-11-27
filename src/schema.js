// Tool schemas as the model sees them, and the check of the arguments the model
// sends before a tool runs.
//
//   full        the tool's JSON Schema as declared: enum, lengths, integer, item
//               types, nested objects; `$ref`s resolved, `$schema` and
//               `definitions` dropped. The default.
//   simplified  types and descriptions only (string / number / boolean / array /
//               object, plus `required`), the shape LangChain.js 0.3 sent. For a
//               model trained or tuned on that shape.
//
// The argument check runs against the schema the model was shown, so in
// simplified mode it accepts exactly what that schema allows. Its messages use
// zod 3's wording, which models have seen a great deal of.


// A list the model sent as ONE string: a JSON array ('["A","B"]') or a
// comma/semicolon/newline-separated list ('A, B'). Some models do this for
// array arguments and do not recover when the call is refused. The values are
// the model's own; only the shape is repaired.
export function listFromString(v) {
  if (typeof v !== 'string') return v;
  const t = v.trim();
  if (!t) return [];
  if (t.startsWith('[')) {
    try { const a = JSON.parse(t); if (Array.isArray(a)) return a; } catch { /* fall through to splitting */ }
  }
  return t.replace(/^\[|\]$/g, '').split(/[,;\n]/).map(x => x.trim().replace(/^["']|["']$/g, '').trim()).filter(Boolean);
}

/** @typedef {'full' | 'simplified'} SchemaMode */

const DRAFT7 = 'http://json-schema.org/draft-07/schema#';

const clone = (v) => JSON.parse(JSON.stringify(v));

// The simplified rendering. Every property collapses to one of five types; enum,
// lengths, patterns, items, nested properties, unions and $ref are lost.
function simplifiedProperty(prop) {
  let out;
  switch (prop?.type) {
    case 'boolean': out = { type: 'boolean' }; break;
    case 'number':
    case 'integer': out = { type: 'number' }; break;
    case 'array': out = { type: 'array' }; break;
    case 'object': out = { type: 'object', properties: {}, additionalProperties: true }; break;
    default: out = { type: 'string' };
  }
  if (prop?.description) out.description = prop.description;
  return out;
}

export function simplifiedSchema(schema) {
  if (!schema || schema.type !== 'object' || !schema.properties) {
    return { type: 'object', properties: {}, additionalProperties: true, $schema: DRAFT7 };
  }
  const properties = {};
  for (const [k, p] of Object.entries(schema.properties)) properties[k] = simplifiedProperty(p);
  const required = (schema.required || []).filter(k => k in properties);
  return { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false, $schema: DRAFT7 };
}

// A `$ref` that zod-to-json-schema writes for a reused field points into
// "#/definitions/<tool>/…", a block a tool server may not send. Resolve it
// against the tool's own schema; one that cannot be resolved becomes an open
// schema with its description, never a dangling reference.
function resolveRefs(node, root) {
  if (Array.isArray(node)) return node.map(n => resolveRefs(n, root));
  if (!node || typeof node !== 'object') return node;
  if (typeof node.$ref === 'string') {
    const { $ref, ...rest } = node;
    const target = pointer(root, $ref) ?? pointer(root, $ref.replace(/^#\/definitions\/[^/]+/, '#'));
    const base = target && !target.$ref ? resolveRefs(clone(target), root) : {};
    return { ...base, ...resolveRefs(rest, root) };
  }
  return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, resolveRefs(v, root)]));
}
function pointer(root, ref) {
  if (!ref.startsWith('#')) return undefined;
  let cur = root;
  for (const part of ref.slice(1).split('/').filter(Boolean)) {
    cur = cur?.[part.replace(/~1/g, '/').replace(/~0/g, '~')];
    if (cur === undefined) return undefined;
  }
  return cur;
}

export function fullSchema(schema) {
  if (!schema || schema.type !== 'object') return { type: 'object', properties: {} };
  const out = resolveRefs(clone(schema), schema);
  delete out.$schema;
  delete out.definitions;
  return out;
}

/**
 * The parameters schema the model is shown for a tool.
 * @param {object} schema  the tool's JSON Schema (type: object)
 * @param {SchemaMode} [mode]
 */
export function renderSchema(schema, mode = 'full') {
  return mode === 'simplified' ? simplifiedSchema(schema) : fullSchema(schema);
}

// ---- Argument check ---------------------------------------------------------

const kindOf = (v) => v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
function received(v) {
  const k = kindOf(v);
  if (k === 'number' && !Number.isFinite(v)) return 'nan';
  return k;
}
function fits(type, v) {
  switch (type) {
    case 'string': return typeof v === 'string';
    case 'boolean': return typeof v === 'boolean';
    case 'number': return typeof v === 'number' && Number.isFinite(v);
    case 'integer': return Number.isInteger(v);
    case 'array': return Array.isArray(v);
    case 'object': return kindOf(v) === 'object';
    case 'null': return v === null;
    default: return true;
  }
}

// Messages in zod 3's words.
function checkValue(v, s, path, issues) {
  if (!s || typeof s !== 'object') return v;
  if (Array.isArray(s.anyOf) || Array.isArray(s.oneOf)) {
    const branches = s.anyOf || s.oneOf;
    for (const b of branches) {
      const sub = [];
      const out = checkValue(v, b, path, sub);
      if (!sub.length) return out;
    }
    issues.push({ path, message: 'Invalid input' });
    return v;
  }
  const types = Array.isArray(s.type) ? s.type : s.type ? [s.type] : [];
  if (types.includes('array') && typeof v === 'string') v = listFromString(v);
  if (types.length && !types.some(t => fits(t, v))) {
    const want = types.length === 1 ? types[0] : types.join(' | ');
    issues.push({ path, message: types.length === 1 && types[0] === 'integer' && typeof v === 'number' ? 'Expected integer, received float' : `Expected ${want}, received ${received(v)}` });
    return v;
  }
  if (Array.isArray(s.enum) && !s.enum.includes(v)) {
    issues.push({ path, message: `Invalid enum value. Expected ${s.enum.map(e => `'${e}'`).join(' | ')}, received '${v}'` });
  }
  if (typeof v === 'string') {
    if (s.minLength !== undefined && v.length < s.minLength) issues.push({ path, message: `String must contain at least ${s.minLength} character(s)` });
    if (s.maxLength !== undefined && v.length > s.maxLength) issues.push({ path, message: `String must contain at most ${s.maxLength} character(s)` });
    if (s.pattern !== undefined && !new RegExp(s.pattern, 'u').test(v)) issues.push({ path, message: 'Invalid' });
  }
  if (typeof v === 'number') {
    if (s.minimum !== undefined && v < s.minimum) issues.push({ path, message: `Number must be greater than or equal to ${s.minimum}` });
    if (s.maximum !== undefined && v > s.maximum) issues.push({ path, message: `Number must be less than or equal to ${s.maximum}` });
    if (s.exclusiveMinimum !== undefined && v <= s.exclusiveMinimum) issues.push({ path, message: `Number must be greater than ${s.exclusiveMinimum}` });
    if (s.exclusiveMaximum !== undefined && v >= s.exclusiveMaximum) issues.push({ path, message: `Number must be less than ${s.exclusiveMaximum}` });
  }
  if (Array.isArray(v)) {
    if (s.minItems !== undefined && v.length < s.minItems) issues.push({ path, message: `Array must contain at least ${s.minItems} element(s)` });
    if (s.maxItems !== undefined && v.length > s.maxItems) issues.push({ path, message: `Array must contain at most ${s.maxItems} element(s)` });
    if (s.items && typeof s.items === 'object' && !Array.isArray(s.items)) v = v.map((x, i) => checkValue(x, s.items, [...path, i], issues));
  }
  if (kindOf(v) === 'object' && s.properties) v = checkObject(v, s, path, issues, { strip: false });
  return v;
}

// Unknown keys at the top level are dropped, as zod's object parse does; nested
// objects keep what they were given.
function checkObject(obj, s, path, issues, { strip }) {
  const out = {};
  const props = s.properties || {};
  for (const k of s.required || []) {
    if (obj[k] === undefined) issues.push({ path: [...path, k], message: 'Required' });
  }
  for (const [k, v] of Object.entries(obj)) {
    if (props[k]) {
      if (v === undefined) continue;
      // A blank value for an optional field that its own schema refuses (an enum,
      // a minimum length) means "not given": models often send "" for an
      // optional field they mean to leave out. Dropped, not refused.
      if (typeof v === 'string' && !v.trim() && !(s.required || []).includes(k)) {
        const blank = [];
        checkValue(v, props[k], [], blank);
        if (blank.length) continue;
      }
      out[k] = checkValue(v, props[k], [...path, k], issues);
    } else if (!strip || s.additionalProperties === true) {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Check `args` against the schema the model was shown. Returns the arguments to
 * run with (lists repaired, unknown keys dropped) and zod-style issues.
 */
export function checkArgs(args, schema) {
  const issues = [];
  if (kindOf(args) !== 'object') {
    return { args, issues: [{ path: [], message: `Expected object, received ${received(args)}` }] };
  }
  const out = checkObject(args, schema || {}, [], issues, { strip: true });
  return { args: out, issues };
}

/** The issues as one line: "a.b: message; c: message". */
export function describeIssues(issues) {
  return issues.map(i => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
}
