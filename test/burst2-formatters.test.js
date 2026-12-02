'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { FORMATTERS, applyFormatters, formatWithPattern, names } = require('../src/template/formatters');
const { TemplateError } = require('../src/template/errors');

const context = { locale: 'en-US', currency: 'USD', timezone: 'UTC', now: '2026-03-14T12:00:00Z' };
const format = (name, value, args = [], ctx = context) => applyFormatters(value, [{ name, args }], ctx);

// Explicit expected values make these independent examples of the public
// formatter contract rather than a second implementation of each formatter.
const examples = [
  ['upper', 'Straße', [], 'STRASSE'],
  ['lower', 'ÉCOLE', [], 'école'],
  ['trim', '\t alpha \n', [], 'alpha'],
  ['title', 'hELLO wORLD', [], 'Hello World'],
  ['number', '1234.567', ['2'], '1,234.57'],
  ['number', true, ['0'], '1'],
  ['number', false, ['0'], '0'],
  ['number', ' 42 ', [''], '42'],
  ['currency', '12.5', ['eur'], '€12.50'],
  ['currency', 12.5, [], '$12.50'],
  ['percent', 0.125, ['1'], '12.5%'],
  ['percent', 0.125, [], '13%'],
  ['round', 12.346, ['2'], 12.35],
  ['round', 1234, ['-2'], 1200],
  ['default', null, ['fallback'], 'fallback'],
  ['default', undefined, [], ''],
  ['default', '', ['fallback'], 'fallback'],
  ['default', 0, ['fallback'], 0],
  ['default', false, ['fallback'], false],
  ['join', ['a', null, undefined, 0, false], ['|'], 'a|||0|false'],
  ['join', ['a', 'b'], [], 'a, b'],
  ['sum', [0.1, 0.2], [], 0.3],
  ['sum', [], [], 0],
  ['sum', [{ n: '1.2' }, { n: true }], ['n'], 2.2],
  ['sumProduct', [{ qty: 2, price: 0.1 }, { qty: 3, price: 0.2 }], ['qty', 'price'], 0.8],
  ['sumProduct', [{ a: 2, b: 3, c: 4 }], ['a', 'b', 'c'], 24],
  ['sumProduct', [], ['qty', 'price'], 0],
  ['filter', [null, {}, { active: '0' }, { active: true }], ['active'], [{ active: true }]],
  ['filter', [{ x: 1 }, { x: '1' }, { x: 2 }], ['x', '1'], [{ x: 1 }, { x: '1' }]],
  ['reject', [null, {}, { active: '0' }, { active: true }], ['active'], [null, {}, { active: '0' }]],
  ['reject', [{ x: 1 }, { x: '1' }, { x: 2 }], ['x', '1'], [{ x: 2 }]],
  ['sort', [10, 2, 1], [], [1, 2, 10]],
  ['sort', ['item10', 'item2', 'item1'], [], ['item1', 'item2', 'item10']],
  ['sort', [null, 2, 1], ['', 'desc'], [2, 1, null]],
  ['sort', [{ n: 2 }, {}, { n: 1 }], ['n'], [{ n: 1 }, { n: 2 }, {}]],
  ['sort', [{ n: 1, id: 'a' }, { n: 1, id: 'b' }], ['n'], [{ n: 1, id: 'a' }, { n: 1, id: 'b' }]],
  ['reverse', [1, 2, 3], [], [3, 2, 1]],
  ['limit', [1, 2, 3], ['2'], [1, 2]],
  ['limit', [1, 2, 3], ['-1'], []],
  ['limit', [1, 2, 3], ['bad'], []],
  ['skip', [1, 2, 3], ['2'], [3]],
  ['skip', [1, 2, 3], ['-1'], [1, 2, 3]],
  ['unique', [1, '1', 1, '1'], [], [1, '1']],
  ['unique', [{ id: 1, a: 'first' }, { id: 1, a: 'last' }, {}], ['id'], [{ id: 1, a: 'first' }, {}]],
  ['groupBy', [{ x: 'b' }, { x: 'a' }, { x: 'b' }], ['x'], [
    { key: 'b', items: [{ x: 'b' }, { x: 'b' }], count: 2 },
    { key: 'a', items: [{ x: 'a' }], count: 1 },
  ]],
  ['groupBy', [null, {}, { x: null }], ['x'], [{ key: '', items: [null, {}, { x: null }], count: 3 }]],
  ['eq', '02', ['2'], true],
  ['ne', 'alpha', ['beta'], true],
  ['gt', '10', ['2'], true],
  ['gte', 2, ['2'], true],
  ['lt', 'alpha', ['beta'], true],
  ['lte', 'beta', ['alpha'], false],
  ['eq', false, ['false'], true],
  ['eq', '2026-03-14T00:00:00Z', ['2026-03-13T20:00:00-04:00'], true],
  ['contains', 'Invoice Ltd', ['LTD'], true],
  ['contains', ['A', 1], ['a'], false],
  ['contains', ['A', 1], ['1'], true],
  ['empty', [], [], true],
  ['empty', false, [], true],
  ['empty', 0, [], false],
  ['notEmpty', {}, [], true],
  ['notEmpty', null, [], false],
  ['past', '2026-03-14T11:59:59Z', [], true],
  ['future', '2026-03-14T12:00:00Z', [], false],
  ['past', Date.parse('2026-03-14T12:00:01Z'), [], false],
  ['before', '2026-03-13', ['2026-03-14'], true],
  ['after', new Date('2026-03-15'), ['2026-03-14'], true],
  ['daysUntil', '2026-03-15T13:00:00Z', [], 2],
  ['daysUntil', '2026-03-13T13:00:00Z', [], -0],
  ['daysSince', '2026-03-13T11:00:00Z', [], 1],
  ['count', null, [], 0],
  ['count', 0, [], 1],
  ['count', [1, 2], [], 2],
  ['add', 0.1, ['0.2'], 0.3],
  ['subtract', 0.3, ['0.1'], 0.2],
  ['multiply', 0.1, ['0.2'], 0.02],
  ['divide', 2, ['3'], 0.666667],
  ['ordinal', 11, [], '11th'],
  ['ordinal', 12, [], '12th'],
  ['ordinal', 13, [], '13th'],
  ['ordinal', 21.9, [], '21st'],
  ['yesno', true, ['Oui', 'Non'], 'Oui'],
  ['yesno', 0, [], 'No'],
];

for (const [i, [name, value, args, expected]] of examples.entries()) {
  test(`formatter contract ${i + 1}: ${name} ${JSON.stringify(args)}`, () => {
    assert.deepEqual(format(name, value, args), expected);
  });
}

const errors = [
  ['number', {}, [], 'formatter_type'],
  ['number', [], [], 'formatter_type'],
  ['number', '', [], 'formatter_type'],
  ['number', null, [], 'formatter_type'],
  ['number', undefined, [], 'formatter_type'],
  ['number', 'NaN', [], 'formatter_type'],
  ['number', 1, ['-1'], 'formatter_arg'],
  ['number', 1, ['21'], 'formatter_arg'],
  ['number', 1, ['1.5'], 'formatter_arg'],
  ['number', 1, ['bad'], 'formatter_arg'],
  ['currency', 1, ['EU'], 'formatter_arg'],
  ['currency', 1, ['123'], 'formatter_arg'],
  ['date', 'not-a-date', [], 'formatter_type'],
  ['join', 'abc', [], 'formatter_type'],
  ['sum', {}, [], 'formatter_type'],
  ['sum', [1, null], [], 'sum_missing_field'],
  ['sum', [{ n: 1 }, null], ['n'], 'sum_missing_field'],
  ['sumProduct', {}, ['a', 'b'], 'formatter_type'],
  ['sumProduct', [], ['a'], 'formatter_arg'],
  ['sumProduct', [{ a: 1 }], ['a', 'b'], 'sum_missing_field'],
  ['sumProduct', [null], ['a', 'b'], 'sum_missing_field'],
  ['filter', [], [], 'formatter_arg'],
  ['reject', [], [], 'formatter_arg'],
  ['groupBy', [], [], 'formatter_arg'],
  ['divide', 1, ['0'], 'formatter_arg'],
  ['past', 12, [], 'formatter_type'],
  ['future', new Date('invalid'), [], 'formatter_type'],
  ['daysUntil', '12', [], 'formatter_type'],
  ['before', '2026-03-14', ['not-a-date'], 'formatter_type'],
  ['after', {}, ['2026-03-14'], 'formatter_type'],
];
for (const [i, [name, value, args, code]] of errors.entries()) {
  test(`formatter rejects ${i + 1}: ${name} with ${code}`, () => {
    assert.throws(() => format(name, value, args), (err) => err instanceof TemplateError && err.code === code);
  });
}

for (const name of ['filter', 'reject', 'sort', 'reverse', 'limit', 'skip', 'unique', 'groupBy']) {
  test(`${name} refuses a scalar list input`, () => {
    assert.throws(() => format(name, 7, ['x']), { code: 'formatter_type' });
  });
}
for (const [name, args] of [['sort', []], ['reverse', []], ['limit', ['1']], ['skip', ['1']], ['unique', []]]) {
  test(`${name} leaves a frozen input list unchanged`, () => {
    const source = Object.freeze([3, 1, 3]);
    const out = format(name, source, args);
    assert.notEqual(out, source);
    assert.deepEqual(source, [3, 1, 3]);
  });
}

test('formatter pipeline preserves numeric results until explicit display formatting', () => {
  const pipeline = [{ name: 'sum', args: [] }, { name: 'divide', args: ['3'] }, { name: 'round', args: ['2'] }];
  const result = applyFormatters([1, 2, 4], pipeline, context);
  assert.equal(result, 2.33);
  assert.equal(typeof result, 'number');
  assert.equal(applyFormatters(result, [{ name: 'currency', args: [] }], context), '$2.33');
});

test('unknown formatter has sorted suggestions and a distinct formatter slot', () => {
  assert.throws(() => format('sortt', []), (err) => {
    assert.equal(err.code, 'unknown_formatter');
    assert.equal(err.formatter, 'sortt');
    assert.equal(err.field, null);
    assert.deepEqual(err.available, names());
    return true;
  });
});

test('empty pipeline preserves object identity', () => {
  const value = { n: 1 };
  assert.equal(applyFormatters(value, [], context), value);
});

test('formatter names reflect every callable export in sorted order', () => {
  assert.deepEqual(names(), Object.keys(FORMATTERS).sort());
  assert.ok(names().every((name) => typeof FORMATTERS[name] === 'function'));
});

for (const [timezone, expected] of [['UTC', '2026-01-01 01:04:05'], ['America/New_York', '2025-12-31 20:04:05'], ['Asia/Tokyo', '2026-01-01 10:04:05']]) {
  test(`date pattern observes ${timezone} at a year boundary`, () => {
    assert.equal(format('date', '2026-01-01T01:04:05Z', ['YYYY-MM-DD HH:mm:ss'], { ...context, timezone }), expected);
  });
}

for (const [style, expected] of [['short', '3/14/26'], ['medium', 'Mar 14, 2026'], ['long', 'March 14, 2026'], ['full', 'Saturday, March 14, 2026']]) {
  test(`date ${style} style is locale based`, () => assert.equal(format('date', '2026-03-14', [style]), expected));
}

test('named date tokens and midnight clock tokens retain their documented meanings', () => {
  assert.equal(formatWithPattern(new Date('2026-03-14T00:04:05Z'), 'YY MMM MMMM DDD DDDD hh:mm:ss A a', 'en-US', 'UTC'),
    '26 Mar March Sat Saturday 12:04:05 AM am');
});

test('German number formatting respects request locale', () => {
  assert.equal(format('number', 1234.5, ['2'], { ...context, locale: 'de-DE' }), '1.234,50');
});
