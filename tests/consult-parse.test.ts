import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuestion } from '../src/consult/parse.js';
import { buildReadings, confirmReading, contextBefore, initialContext, MAX_READINGS } from '../src/consult/context.js';
import type { DiscourseContext } from '../src/consult/context.js';
import { lexicon } from './support.js';

const known = new Map([
  ['main', {}], ['accent', {}]
]);

test('显式部件名、指示词和代词被识别为不同指称，指示词不吞代词', () => {
  const cases: Array<[string, Array<[string, string | undefined, boolean]>, string]> = [
    ['这条里的配石呢？', [['named', 'accent', false]], 'singular'],
    ['这颗主石是什么材质', [['named', 'main', false]], 'singular'],
    ['那它和主石都是没有处理过的么', [['anaphor', undefined, false], ['named', 'main', false]], 'joint'],
    ['它有处理过吗', [['anaphor', undefined, false]], 'singular'],
    ['这两个都是真的吗', [['demonstrative', undefined, true]], 'joint']
  ];
  for (const [question, expected, quantifier] of cases) {
    const shape = parseQuestion(question, lexicon());
    assert.deepEqual(
      shape.targets.map((target) => [target.kind, target.code, target.plural]),
      expected, question
    );
    assert.equal(shape.quantifier, quantifier, question);
  }
});

test('提问范围区分逐个问、合起来问和只问一颗', () => {
  assert.equal(parseQuestion('哪一颗能确认没处理', lexicon()).quantifier, 'each');
  assert.equal(parseQuestion('两颗分别是什么材质', lexicon()).quantifier, 'each');
  assert.equal(parseQuestion('这两个都是真的吗', lexicon()).quantifier, 'joint');
  assert.equal(parseQuestion('它们都没处理吗', lexicon()).quantifier, 'joint');
  assert.equal(parseQuestion('配石是真的吗', lexicon()).quantifier, 'singular');
});

test('属性线索识别显式属性词与具体术语，并标注真伪问题', () => {
  const treatment = parseQuestion('那它和主石都是没有处理过的么', lexicon());
  assert.deepEqual(treatment.features.map((cue) => cue.feature), ['treatment']);
  assert.equal(treatment.polarity, 'negative');
  const authenticity = parseQuestion('这两个都是真的吗', lexicon());
  assert.deepEqual(authenticity.features.map((cue) => cue.feature), ['authenticity']);
  const material = parseQuestion('配石是真的吗', lexicon());
  assert.deepEqual(material.features.map((cue) => cue.feature), ['authenticity']);
});

test('没有属性线索的问句保留未知属性，不凭空假设为材质', () => {
  const shape = parseQuestion('这条里的配石呢？', lexicon());
  assert.equal(shape.features.length, 0);
  assert.equal(shape.unknownCues.length, 1);
  const result = buildReadings(shape, initialContext(known));
  assert.deepEqual([...new Set(result.readings.map((reading) => reading.feature))], ['unknown']);
});

test('单数回指不硬绑定最近部件，而是把已知部件都保留为候选解读', () => {
  const previous = parseQuestion('配石是真的吗', lexicon());
  const prior = buildReadings(previous, initialContext(known));
  const context = contextBefore([{
    question: previous, readings: prior.readings, confirmedReading: prior.readings[0]
  }], known);
  assert.deepEqual([...context.confirmed.keys()], ['accent']);
  const shape = parseQuestion('它有处理过吗', lexicon());
  const result = buildReadings(shape, context);
  const parts = result.readings.map((reading) => reading.targets.map((target) => target.part).join('+'));
  assert.ok(parts.includes('main'), '应保留主石候选，不能只绑最近的配石');
  assert.ok(parts.includes('accent'));
});

test('集合指称在已知部件上展开为单个合起来问的解读', () => {
  const shape = parseQuestion('这两个都是真的吗', lexicon());
  const result = buildReadings(shape, initialContext(known));
  assert.equal(result.readings.length, 1);
  assert.deepEqual(result.readings[0].targets.map((target) => target.part).sort(), ['accent', 'main']);
  assert.equal(result.readings[0].quantifier, 'joint');
});

test('逐个问且无指称词时落到全部已知部件', () => {
  const shape = parseQuestion('哪一颗能确认没处理', lexicon());
  const result = buildReadings(shape, initialContext(known));
  assert.equal(result.readings.length, 1);
  assert.equal(result.readings[0].quantifier, 'each');
  assert.deepEqual(result.readings[0].targets.map((target) => target.part).sort(), ['accent', 'main']);
});

test('没有任何已知部件时不能猜测，标记为待澄清', () => {
  const shape = parseQuestion('它有处理过吗', lexicon());
  const result = buildReadings(shape, initialContext(new Map()));
  assert.equal(result.unresolvedReferent, true);
  assert.equal(result.readings.length, 0);
  assert.ok(result.clarificationPoints.join('').includes('指示词'));
});

test('澄清只能在候选解读内确认部件，确认后标记为已命名绑定', () => {
  const shape = parseQuestion('它有处理过吗', lexicon());
  const result = buildReadings(shape, initialContext(known));
  const confirmed = confirmReading(result.readings, ['accent']);
  assert.deepEqual(confirmed.targets.map((target) => target.part), ['accent']);
  assert.ok(confirmed.targets.every((target) => target.how === 'named'));
  assert.throws(() => confirmReading(result.readings, ['chain']), /候选解读/);
});

test('候选解读过多时截断并给出澄清要点', () => {
  const many = new Map(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']
    .map((code) => [code, {}]));
  const shape = parseQuestion('它有处理过吗', lexicon());
  const result = buildReadings(shape, initialContext(many));
  assert.equal(result.truncated, true);
  assert.ok(result.readings.length <= MAX_READINGS);
  assert.ok(result.clarificationPoints.join('').includes(String(MAX_READINGS)));
});

test('语境按已确认轮次累积，但已确认部件不与已知全集冲突', () => {
  const context: DiscourseContext = initialContext(known);
  const first = parseQuestion('配石是真的吗', lexicon());
  const firstResult = buildReadings(first, context);
  const next = contextBefore([{
    question: first, readings: firstResult.readings, confirmedReading: firstResult.readings[0]
  }], known);
  assert.ok(next.confirmed.has('accent'));
  assert.ok(next.known.has('main') && next.known.has('accent'));
});
