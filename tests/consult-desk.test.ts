import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dictionary } from '../src/io/schema.js';
import type { BatchItem, DictionaryData } from '../src/io/schema.js';
import { Auditor } from '../src/casebook/audit.js';
import { ConsultationDesk } from '../src/consult/desk.js';
import { consultEvent } from '../src/io/consult-schema.js';
import type { AnswerRevision } from '../src/consult/model.js';

const dict: DictionaryData = dictionary(JSON.parse(readFileSync('fixtures/dictionary.json', 'utf8')));

function item(certificate: string, caseId = 'ring'): BatchItem {
  return {
    caseId, listingVersion: 'l1', certificateVersion: 'c1',
    listing: '主石为翡翠。配石为玻璃。', certificate
  };
}

function desk(certificate: string, caseId = 'ring'): ConsultationDesk {
  const input = item(certificate, caseId);
  return new ConsultationDesk(new Auditor(dict).audit(input), input, dict);
}

function ask(workbench: ConsultationDesk, turn: number, text: string): AnswerRevision {
  return workbench.handle(
    { type: 'question', caseId: workbench.session.caseId, turn, text }, turn) as AnswerRevision;
}

test('处理方式按部件分别核对：未见检出可确认，证书缺项给出可核验的检测信息', () => {
  // 主石未见染色；配石证书完全没有处理项。
  const workbench = desk('主石为翡翠，未见染色。配石为玻璃。');
  const revision = ask(workbench, 1, '哪一颗能确认没处理');
  assert.equal(revision.status, 'answered');
  assert.equal(revision.answer?.quantifier, 'each');
  assert.equal(revision.answer?.overall, 'gap');
  const byPart = new Map(revision.answer!.targets.map((target) => [target.part, target]));
  assert.equal(byPart.get('main')?.status, 'confirmed');
  assert.equal(byPart.get('accent')?.status, 'gap');
  assert.ok(byPart.get('main')?.evidence.length);
  const test = revision.suggestedTests.find((row) => row.part === 'accent');
  assert.ok(test && test.feature === 'treatment');
  assert.match(test.test, /红外/);
  assert.ok(revision.undetermined.some((row) => row.part === 'accent'));
});

test('检出处理与“没处理过”提问相冲突', () => {
  const workbench = desk('主石为翡翠，未见染色。配石为玻璃，经染色。');
  const revision = ask(workbench, 1, '这两个都是没有处理过的么');
  const byPart = new Map(revision.answer!.targets.map((target) => [target.part, target.status]));
  assert.equal(byPart.get('accent'), 'contradicted');
  assert.equal(byPart.get('main'), 'confirmed');
  assert.equal(revision.answer?.overall, 'contradicted');
});

test('真伪问题在两颗都有确定材质结论时收敛，直接回答并附各自证据', () => {
  const workbench = desk('主石为翡翠。配石为玻璃。');
  const revision = ask(workbench, 1, '它是真的吗');
  // “它”可指主石或配石，但两种解读都确认材质为真，故直接答而不澄清。
  assert.equal(revision.status, 'answered');
  assert.equal(revision.answer?.overall, 'confirmed');
  const parts = revision.answer!.targets.map((target) => target.part).sort();
  assert.deepEqual(parts, ['accent', 'main']);
  assert.ok(revision.answer!.targets.every((target) => target.evidence.length > 0));
});

test('不同解读会改变答案时说明还要确认什么，而不是硬选最近部件', () => {
  // 主石处理明确、配石处理缺项：问“它没处理过吧”会因所指不同而结论不同。
  const workbench = desk('主石为翡翠，未见染色。配石为玻璃。');
  const revision = ask(workbench, 1, '它没处理过吧');
  assert.equal(revision.status, 'clarification');
  const overalls = revision.clarification!.candidates.map((candidate) => candidate.overall);
  assert.ok(overalls.includes('confirmed') && overalls.includes('gap'));
  const parts = revision.clarification!.candidates.flatMap((candidate) =>
    candidate.targets.map((target) => target.part));
  assert.ok(parts.includes('main') && parts.includes('accent'));
});

test('澄清后按确认解读作答，且不就已确认部件再次追问', () => {
  const workbench = desk('主石为翡翠，未见染色。配石为玻璃。');
  ask(workbench, 1, '它没处理过吧');
  const resolved = workbench.handle(
    { type: 'clarification', caseId: workbench.session.caseId, turn: 1, parts: ['main'] }, 2) as AnswerRevision;
  assert.equal(resolved.status, 'answered');
  assert.deepEqual(resolved.answer?.targets.map((target) => target.part), ['main']);
  assert.equal(workbench.session.turns[0].state, 'resolved');
  // 后续问句语境已含 main，不会再要求确认主石。
  const follow = ask(workbench, 2, '那它有颜色结论吗');
  assert.ok(follow.clarification === undefined ||
    !follow.clarification.candidates.some((c) =>
      c.targets.length === 1 && c.targets[0].part === 'main'));
});

test('补充鉴定到达后新增修订：旧答复可查，新答复合并新依据并消除缺项', () => {
  const workbench = desk('主石为翡翠，未见染色。配石为玻璃。');
  const first = ask(workbench, 1, '哪一颗能确认没处理');
  assert.equal(first.revision, 1);
  assert.deepEqual(first.evidenceVersions, ['c1']);
  workbench.handle({
    type: 'supplement', caseId: workbench.session.caseId, supplementId: 's1',
    certificateVersion: 'c2', certificate: '配石未见染色。'
  }, 2);
  const turn = workbench.session.turns[0];
  assert.equal(turn.revisions.length, 2);
  // 旧修订保持原样。
  assert.equal(turn.revisions[0].answer?.overall, 'gap');
  assert.deepEqual(turn.revisions[0].evidenceVersions, ['c1']);
  const latest = turn.revisions[1];
  assert.equal(latest.answer?.overall, 'confirmed');
  assert.deepEqual(latest.evidenceVersions, ['c1', 'c2']);
  assert.ok(latest.evidenceUsed.some((row) => row.claimId === 's1/c1' && row.version === 'c2'));
  assert.equal(latest.undetermined.length, 0);
});

test('新报告先到、澄清后到也能继续问答，同一问题沿用原证据并新增依据', () => {
  const workbench = desk('主石为翡翠，未见染色。配石为玻璃。');
  ask(workbench, 1, '那它和主石都是没有处理过的么');
  assert.equal(workbench.session.turns[0].revisions.at(-1)?.status, 'clarification');
  // 先收到补充鉴定。
  workbench.handle({
    type: 'supplement', caseId: workbench.session.caseId, supplementId: 's1',
    certificateVersion: 'c2', certificate: '配石未见染色。'
  }, 2);
  // 再收到用户澄清。
  const resolved = workbench.handle({
    type: 'clarification', caseId: workbench.session.caseId, turn: 1, parts: ['accent', 'main']
  }, 3) as AnswerRevision;
  assert.equal(resolved.status, 'answered');
  assert.equal(resolved.answer?.overall, 'confirmed');
  const versions = new Set(resolved.evidenceUsed.map((row) => row.version));
  assert.ok(versions.has('c1') && versions.has('c2'));
  // 原问题以确认语境为准，旧答复仍保留。
  assert.ok(workbench.session.turns[0].revisions.length >= 3);
  assert.equal(workbench.session.turns[0].revisions[0].status, 'clarification');
});

test('新答复仍体现无法判断的部分，不会因补充报告把缺项说成已确认', () => {
  const workbench = desk('主石为翡翠，未见染色。配石为玻璃。');
  ask(workbench, 1, '哪一颗能确认没处理');
  // 补充报告只确认了配石材质，仍未涉及处理。
  workbench.handle({
    type: 'supplement', caseId: workbench.session.caseId, supplementId: 's1',
    certificateVersion: 'c2', certificate: '配石证实为玻璃。'
  }, 2);
  const latest = workbench.session.turns[0].revisions.at(-1)!;
  const accent = latest.answer!.targets.find((target) => target.part === 'accent');
  assert.equal(accent?.status, 'gap');
  assert.ok(latest.undetermined.some((row) => row.part === 'accent' && row.feature === 'treatment'));
  assert.ok(latest.suggestedTests.some((row) => row.part === 'accent'));
});

test('会话绑定原始报告指纹与文档版本，证据编号带来源版本', () => {
  const input = item('主石为翡翠。配石为玻璃。');
  const workbench = new ConsultationDesk(new Auditor(dict).audit(input), input, dict);
  assert.match(workbench.session.originReport, /^[a-f0-9]{64}$/);
  assert.equal(workbench.session.format, 'stone-consult-1');
  const revision = ask(workbench, 1, '配石是真的吗');
  assert.ok(revision.evidenceUsed.every((row) => row.version === 'c1'));
  // 报告由原件出具，再绑定到改了版本标签或正文的件，必须被拒绝。
  const originReport = new Auditor(dict).audit(input);
  assert.throws(() => {
    const relabeled: BatchItem = { ...input, certificateVersion: 'other' };
    return new ConsultationDesk(originReport, relabeled, dict);
  }, /同一份/);
  assert.throws(() => {
    const swapped: BatchItem = { ...input, certificate: '主石为玻璃。配石为玻璃。' };
    return new ConsultationDesk(originReport, swapped, dict);
  }, /同一份/);
});

test('重复轮次、重复补充件和未知澄清轮次被拒绝', () => {
  const workbench = desk('主石为翡翠。配石为玻璃。');
  ask(workbench, 1, '配石是真的吗');
  assert.throws(() => ask(workbench, 1, '主石是真的吗'), /轮次编号重复/);
  workbench.handle({
    type: 'supplement', caseId: workbench.session.caseId, supplementId: 's1',
    certificateVersion: 'c2', certificate: '配石未见染色。'
  }, 2);
  assert.throws(() => workbench.handle({
    type: 'supplement', caseId: workbench.session.caseId, supplementId: 's2',
    certificateVersion: 'c2', certificate: '配石未见注胶。'
  }, 3), /版本/);
  assert.throws(() => workbench.handle({
    type: 'clarification', caseId: workbench.session.caseId, turn: 9, parts: ['main']
  }, 4), /尚未受理/);
});

test('咨询事件输入合同校验字段与取值', () => {
  const question = consultEvent({ type: 'question', caseId: 'ring', turn: 1, text: '配石呢' });
  assert.equal(question.type, 'question');
  assert.throws(() => consultEvent({ type: 'question', caseId: 'ring', turn: 0, text: 'x' }), /轮次/);
  assert.throws(() => consultEvent({ type: 'clarification', caseId: 'ring', turn: 1, parts: [] }), /数组/);
  assert.throws(() => consultEvent({ type: 'clarification', caseId: 'ring', turn: 1, parts: ['a', 'a'] }), /重复/);
  assert.throws(() => consultEvent({ type: 'other', caseId: 'ring' }), /事件类型/);
  const supplement = consultEvent({
    type: 'supplement', caseId: 'ring', supplementId: 's1',
    certificateVersion: 'c2', certificate: '配石未见染色。'
  });
  assert.equal(supplement.type, 'supplement');
});

test('指称无法绑定到任何已知部件时给出澄清而不是空答复', () => {
  const input: BatchItem = {
    caseId: 'empty', listingVersion: 'l1', certificateVersion: 'c1',
    listing: '导语。', certificate: '无有效鉴定内容。'
  };
  const workbench = new ConsultationDesk(new Auditor(dict).audit(input), input, dict);
  const revision = ask(workbench, 1, '它有处理过吗');
  assert.equal(revision.status, 'clarification');
  assert.equal(revision.clarification?.candidates.length, 0);
  assert.match(revision.clarification?.question ?? '', /指示词|部件/);
});

test('属性未明确时不能用部件澄清代替属性确认', () => {
  const workbench = desk('主石为翡翠，未见染色。配石为玻璃。');
  const revision = ask(workbench, 1, '这条里的配石呢？');
  assert.equal(revision.status, 'clarification');
  assert.ok(revision.clarification?.question.includes('属性'));
  assert.ok(workbench.session.turns[0].clarificationPoints.join('').includes('属性'));
  assert.throws(() => workbench.handle({
    type: 'clarification', caseId: workbench.session.caseId, turn: 1, parts: ['accent']
  }, 2), /属性/);
  assert.equal(workbench.session.turns[0].state, 'open');
});

test('疑似材质表述不能确认真伪', () => {
  const workbench = desk('主石疑似翡翠。配石为玻璃。');
  const revision = ask(workbench, 1, '这两个都是真的吗');
  const byPart = new Map(revision.answer!.targets.map((target) => [target.part, target.status]));
  assert.equal(byPart.get('main'), 'unknown');
  assert.equal(byPart.get('accent'), 'confirmed');
});
