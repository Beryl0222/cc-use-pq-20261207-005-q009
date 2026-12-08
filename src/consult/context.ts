import type { Span } from '../text/source.js';
import type {
  ConsultFeature, QuestionShape, Reading, ResolvedTarget, TargetExpression
} from './model.js';

/** 最多展开的解读数；超出说明歧义无法在不打扰用户的情况下收敛。 */
export const MAX_READINGS = 8;

export interface KnownPart {
  binding?: Span;
}

export interface DiscourseContext {
  /** 已经明确的部件：显式命名或用户澄清确认过。 */
  confirmed: Map<string, { binding: Span; turn: number }>;
  /** 会话中出现过的全部部件（含已明确者）。 */
  mentioned: Map<string, { binding: Span; turn: number }>;
  /** 本核对件商品说明与证书中出现过的部件，是回指可合理指向的全集。 */
  known: Map<string, KnownPart>;
}

export interface ReadingResult {
  readings: Reading[];
  /** 指称无法绑定，需要先确认所指。 */
  unresolvedReferent: boolean;
  /** 解读组合过多，已截断。 */
  truncated: boolean;
  /** 可直接向用户提出的澄清要点（与生成的候选解读对应）。 */
  clarificationPoints: string[];
}

export function initialContext(known: Map<string, KnownPart> = new Map()): DiscourseContext {
  return { confirmed: new Map(), mentioned: new Map(), known };
}

/** 根据截至当前轮之前的会话重算语境，保证同一问句可被重复解读。 */
export function contextBefore(
  previous: Array<{ question: QuestionShape; readings: Reading[]; confirmedReading?: Reading }>,
  known: Map<string, KnownPart> = new Map()
): DiscourseContext {
  const context = initialContext(known);
  for (const turn of previous) {
    const chosen = turn.confirmedReading;
    for (const target of turn.question.targets) {
      if (target.kind === 'named' && target.code) {
        context.confirmed.set(target.code, { binding: target.span, turn: -1 });
        context.mentioned.set(target.code, { binding: target.span, turn: -1 });
      }
    }
    if (chosen) {
      for (const resolved of chosen.targets) {
        context.confirmed.set(resolved.part, { binding: resolved.binding, turn: -1 });
        context.mentioned.set(resolved.part, { binding: resolved.binding, turn: -1 });
      }
    }
  }
  return context;
}

interface CandidateBinding {
  part: string;
  binding: Span;
  how: ResolvedTarget['how'];
}

/** 单个指称的候选绑定；多个候选意味着该指称本身有歧义。 */
function candidatesFor(
  expression: TargetExpression, context: DiscourseContext
): CandidateBinding[] {
  if (expression.kind === 'named' && expression.code) {
    return [{ part: expression.code, binding: expression.span, how: 'named' }];
  }
  const ordered = (map: Map<string, { binding: Span }>): CandidateBinding[] =>
    [...map.entries()].map(([part, info]) => ({ part, binding: info.binding, how: 'anaphor' as const }));

  if (expression.plural) {
    // 集合指称：在已知部件全集中取至少两个部件；信息不足时不猜测，留待澄清。
    const poolMap = context.confirmed.size >= 2 ? context.confirmed
      : context.mentioned.size >= 2 ? context.mentioned
        : context.known.size >= 2 ? context.known : new Map<string, { binding?: Span }>();
    if (poolMap.size < 2) {
      return [];
    }
    const pool: CandidateBinding[] = [...poolMap.entries()].map(([part, info]) => ({
      part, binding: info.binding ?? expression.span,
      how: context.confirmed.has(part) ? 'anaphor' : 'inherited'
    }));
    // 集合作为一个整体指称返回，部件列表由上层展开。
    return pool.sort((a, b) => a.part.localeCompare(b.part));
  }

  // 单数回指/指示：
  // 上一轮的被比较对象与当前所指可能不同，因此不能硬绑定到最近出现或刚确认的部件。
  // 以本核对件已知部件为全集，把每个部件都保留为独立解读，交由澄清区分；
  // 已明确/出现过的部件 how 标 anaphor，其余已知部件标 inherited 以示依据较弱。
  if (!context.known.size && !context.mentioned.size && !context.confirmed.size) {
    return [];
  }
  const pool = new Map<string, CandidateBinding>();
  for (const [part, info] of context.known) {
    pool.set(part, { part, binding: info.binding ?? expression.span, how: 'inherited' });
  }
  for (const binding of ordered(context.mentioned)) {
    pool.set(binding.part, { ...binding, how: 'inherited' });
  }
  for (const binding of ordered(context.confirmed)) {
    pool.set(binding.part, { ...binding, how: 'anaphor' });
  }
  return [...pool.values()];
}

function expandTargets(
  expression: TargetExpression, expressionIndex: number, context: DiscourseContext
): ResolvedTarget[][] {
  const candidates = candidatesFor(expression, context);
  if (!candidates.length) {
    return [];
  }
  if (expression.plural) {
    // 集合指称在每种解读里都展开为全部候选部件，保持集合顺序稳定。
    const ordered = candidates.sort((a, b) => a.part.localeCompare(b.part));
    return [ordered.map((candidate, order) => ({
      index: expressionIndex, part: candidate.part, binding: candidate.binding,
      how: order === 0 ? 'anaphor' : 'inherited'
    }))];
  }
  return candidates.map((candidate) => [{
    index: expressionIndex, part: candidate.part, binding: candidate.binding, how: candidate.how
  }]);
}

function cross(list: ResolvedTarget[][][]): ResolvedTarget[][] {
  let acc: ResolvedTarget[][] = [[]];
  for (const groups of list) {
    const next: ResolvedTarget[][] = [];
    for (const prefix of acc) {
      for (const group of groups) {
        next.push([...prefix, ...group]);
      }
    }
    acc = next;
  }
  return acc;
}

function featureCandidates(shape: QuestionShape): ConsultFeature[] {
  const distinct = [...new Set(shape.features.map((cue) => cue.feature))];
  return distinct;
}

export function buildReadings(shape: QuestionShape, context: DiscourseContext): ReadingResult {
  const clarificationPoints: string[] = [];
  const features = featureCandidates(shape);
  if (shape.unknownCues.length) {
    clarificationPoints.push('问句没有可识别的属性词，需要确认问的是材质、处理、产地还是其他属性');
  } else if (features.length > 1) {
    clarificationPoints.push('问句同时涉及多个属性，需要确认本次要核对哪一项：' + features.join('、'));
  }

  let bindings: ResolvedTarget[][];
  let unresolvedReferent = false;
  if (!shape.targets.length) {
    // 没有任何指称词：逐个问（哪一颗）落到全部已知部件；
    // 其他无指称问句仅当语境中已有明确部件时才可继承。都不满足时必须澄清，
    // 不能把最近出现的词当作所指。
    const pool = shape.quantifier === 'each' ? context.known
      : context.confirmed.size ? context.confirmed : context.mentioned;
    if (!pool.size) {
      bindings = [];
      unresolvedReferent = true;
      clarificationPoints.push('问句缺少部件指称，且尚无已明确部件，需要确认问的是哪一部件');
    } else {
      const parts = [...pool.keys()].sort();
      bindings = [parts.map((part) => ({
        index: -1, part,
        binding: pool.get(part)!.binding ?? shape.cueSpans[0] ?? shape.unknownCues[0],
        how: 'inherited' as const
      }))];
    }
  } else {
    const perExpression = shape.targets.map((target, index) => expandTargets(target, index, context));
    unresolvedReferent = perExpression.some((group) => group.length === 0);
    if (unresolvedReferent) {
      bindings = [];
      clarificationPoints.push('存在无法绑定的指称，需要确认该指示词具体指哪一部件');
    } else {
      bindings = cross(perExpression);
    }
  }

  const effectiveFeatures: ConsultFeature[] = features.length ? features : ['unknown'];
  let truncated = false;
  const readings: Reading[] = [];
  for (const feature of effectiveFeatures) {
    for (const targets of bindings) {
      // 同一解读内去除重复部件，保持出现顺序。
      const unique = targets.filter((target, index) =>
        targets.findIndex((other) => other.part === target.part) === index);
      if (readings.length >= MAX_READINGS) {
        truncated = true;
        break;
      }
      readings.push({
        feature, quantifier: shape.quantifier, polarity: shape.polarity, targets: unique
      });
    }
  }
  if (truncated) {
    clarificationPoints.push('候选解读超过 ' + MAX_READINGS + ' 种，需要用户缩小所指范围');
  }
  return { readings, unresolvedReferent, truncated, clarificationPoints };
}

/** 用户澄清只能确认部件；属性仍以问句中唯一可识别的属性为准。 */
export function confirmReading(readings: Reading[], parts: string[]): Reading {
  const wanted = new Set(parts);
  const match = readings.find((reading) =>
    reading.targets.length === parts.length &&
    reading.targets.every((target) => wanted.has(target.part)));
  if (!match) {
    const available = [...new Set(readings.flatMap((reading) =>
      reading.targets.map((target) => target.part)))];
    throw new Error('澄清部件与候选解读不一致，可确认的部件为：' +
      (available.length ? available.join('、') : '（无候选）'));
  }
  return {
    ...match,
    targets: match.targets.map((target) => ({ ...target, how: 'named' as const }))
  };
}
