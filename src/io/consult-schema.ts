import { identifier, keys, lineText, oneOf, record } from './schema.js';
import type { ConsultEvent } from '../consult/model.js';

const eventTypes = ['question', 'supplement', 'clarification'] as const;

function parts(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 20) {
    throw new Error('澄清部件须为不超过二十项的非空数组');
  }
  const parts = value.map((item) => identifier(item, '澄清部件'));
  if (new Set(parts).size !== parts.length) {
    throw new Error('澄清部件重复');
  }
  return parts;
}

export function consultEvent(value: unknown): ConsultEvent {
  const raw = record(value, '咨询事件');
  const type = oneOf(raw.type, eventTypes, '事件类型');
  const base = ['type', 'caseId'];
  if (type === 'question') {
    keys(raw, [...base, 'turn', 'text']);
    if (typeof raw.turn !== 'number' || !Number.isSafeInteger(raw.turn) || raw.turn < 1 || raw.turn > 10_000) {
      throw new Error('咨询轮次须为 1 到 10000 的整数');
    }
    return {
      type, caseId: identifier(raw.caseId, '核对件编号'),
      turn: raw.turn, text: lineText(raw.text, '咨询问句', 2000)
    };
  }
  if (type === 'supplement') {
    keys(raw, [...base, 'supplementId', 'certificateVersion', 'certificate']);
    return {
      type,
      caseId: identifier(raw.caseId, '核对件编号'),
      supplementId: identifier(raw.supplementId, '补充鉴定编号'),
      certificateVersion: identifier(raw.certificateVersion, '补充鉴定版本'),
      certificate: lineText(raw.certificate, '补充鉴定文字', 20_000)
    };
  }
  keys(raw, [...base, 'turn', 'parts']);
  if (typeof raw.turn !== 'number' || !Number.isSafeInteger(raw.turn) || raw.turn < 1 || raw.turn > 10_000) {
    throw new Error('咨询轮次须为 1 到 10000 的整数');
  }
  return {
    type, caseId: identifier(raw.caseId, '核对件编号'), turn: raw.turn, parts: parts(raw.parts)
  };
}
