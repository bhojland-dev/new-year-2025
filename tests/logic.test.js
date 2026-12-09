// Kør: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
const ctx = { module: { exports: {} } };
vm.runInNewContext(src, ctx);
const plain = (fn) => (...a) => JSON.parse(JSON.stringify(fn(...a))); // vm-arrays -> almindelige arrays
const validatePoints = plain(ctx.module.exports.validatePoints);
const computeResults = plain(ctx.module.exports.computeResults);
const isValidEmail = ctx.module.exports.isValidEmail;

const menus = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => ({ id, name: 'Menu ' + id.toUpperCase(), link: '' }));

test('gyldig fordeling på 26 point accepteres, manglende menuer = 0', () => {
  const r = validatePoints(menus, { a: 8, b: 8, c: 8, d: 2 });
  assert.strictEqual(r.e, 0);
  assert.strictEqual(Object.values(r).reduce((x, y) => x + y, 0), 26);
});

test('afviser forkert total, over max, negative, decimaler, ukendt menu', () => {
  assert.throws(() => validatePoints(menus, { a: 8, b: 8, c: 8 }), /præcis 26/);
  assert.throws(() => validatePoints(menus, { a: 9, b: 8, c: 8, d: 1 }), /Maks 8/);
  assert.throws(() => validatePoints(menus, { a: -1, b: 8, c: 8, d: 8, e: 3 }), /negative/);
  assert.throws(() => validatePoints(menus, { a: 7.5, b: 8, c: 8, d: 2.5 }), /hele tal/);
  assert.throws(() => validatePoints(menus, { x: 8, a: 8, b: 8, c: 2 }), /Ukendt menu/);
  assert.throws(() => validatePoints(menus, { a: '8', b: 8, c: 8, d: 2 }), /hele tal/);
});

const ballot = (name, pts) => Object.entries(pts).map(([menuId, points]) => ({ name, menuId, points }));

test('vinder = flest point', () => {
  const votes = [...ballot('Anna', { a: 8, b: 8, c: 8, d: 2 }), ...ballot('Bo', { a: 8, b: 6, e: 8, f: 4 })];
  const r = computeResults(menus, votes);
  assert.deepStrictEqual(r.winners, ['a']);
  assert.strictEqual(r.tie, false);
  assert.strictEqual(r.voterCount, 2);
  assert.strictEqual(r.ranking[0].points, 16);
});

test('pointlighed afgøres af flest personer der gav point', () => {
  // a: 8 point fra 1 person; b: 4+4 = 8 point fra 2 personer
  const votes = [...ballot('Anna', { a: 8, b: 4, c: 8, d: 6 }), ...ballot('Bo', { b: 4, e: 8, f: 8, g: 6 })];
  const r = computeResults(menus, votes);
  const a = r.ranking.find((x) => x.id === 'a'), b = r.ranking.find((x) => x.id === 'b');
  assert.ok(b.rank < a.rank);
  // Top: c=8(1), e=8(1), f=8(1), a=8(1), b=8(2) -> b vinder alene
  assert.deepStrictEqual(r.winners, ['b']);
  assert.strictEqual(r.tie, false);
});

test('stadig lige = uafgjort med delt placering', () => {
  const votes = [...ballot('Anna', { a: 8, b: 8, c: 5, d: 5 }), ...ballot('Bo', { a: 5, b: 5, e: 8, f: 8 })];
  const r = computeResults(menus, votes);
  assert.deepStrictEqual([...r.winners].sort(), ['a', 'b']);
  assert.strictEqual(r.tie, true);
  assert.strictEqual(r.ranking[0].rank, 1);
  assert.strictEqual(r.ranking[1].rank, 1);
  assert.strictEqual(r.ranking[2].rank, 3);
});

test('ingen stemmer = ingen vinder', () => {
  const r = computeResults(menus, []);
  assert.deepStrictEqual(r.winners, []);
  assert.strictEqual(r.voterCount, 0);
});

test('mailvalidering', () => {
  assert.ok(isValidEmail('anja@example.dk'));
  assert.ok(isValidEmail(' lars.hansen+nyt@gmail.com '));
  assert.ok(!isValidEmail('anja'));
  assert.ok(!isValidEmail('anja@dk'));
  assert.ok(!isValidEmail('a@b.dk, c@d.dk'));
  assert.ok(!isValidEmail(''));
});
