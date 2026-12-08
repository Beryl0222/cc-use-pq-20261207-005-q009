import type { Claim } from '../claims/model.js';
import type { Feature, Lexicon } from '../text/lexicon.js';
import type {
  AnswerRevision, Reading, ReadingAnswer, TargetStatus, TargetVerdict
} from './model.js';

export interface EvidenceClaim {
  claimId: string;
  version: string;
  part: string | null;
  feature: Feature;
  mode: Claim['mode'];
  values: string[];
  span: Claim['span'];
}

export interface EvidenceBase {
  versions: string[];
  claims: EvidenceClaim[];
}

/** 证书缺项时，可提交下一次核验的检测信息。 */
const GAP_TESTS: Record<Feature, { test: string; detail: string }> = {
  treatment: {
    test: '红外光谱与放大检查',
    detail: '针对染色、注胶、上蜡等处理分别出具是否检出及检测方法'
  },
  material: {
    test: '矿物成分与折射率检测',
    detail: '明确具体矿物种类，并附主要鉴定依据'
  },
  origin: {
    test: '产地专项溯源',
    detail: '结合包裹体与微量元素分析出具产地结论或明确无法判定'
  },
  appearance: {
    test: '比色与外观描述',
    detail: '在标准化光源下记录颜色级别及是否为天然成因'
  },
  mass: {
    test: '称重复核',
    detail: '使用检定合格天平复称并标注毫克值与公差'
  },
  size: {
    test: '尺寸实测',
    detail: '用校准量具测量长、宽、厚并标注微米值与公差'
  }
};

const ACTIVE = new Set<Claim['mode']>(['asserted', 'denied', 'alternatives']);

const FEATURE_TEXT: Record<Feature, string> = {
  material: '材质', treatment: '处理方式', origin: '产地',
  appearance: '颜色外观', mass: '重量', size: '尺寸'
};

function groupClaims(base: EvidenceBase, part: string, feature: Feature): EvidenceClaim[] {
  return base.claims.filter((claim) => claim.part === part && claim.feature === feature);
}

function joinNote(notes: string[]): string {
  const unique = [...new Set(notes)];
  return unique.length ? unique.join('；') : '暂无鉴定文字';
}

/** 评估单个部件、单项属性。 */
function evaluateTarget(
  reading: Reading, part: string, base: EvidenceBase, lexicon: Lexicon
): TargetVerdict {
  if (reading.feature === 'unknown') {
    return {
      part, status: 'unknown', evidence: [],
      note: '问句未指明要核对的属性，需先确认问材质、处理、产地、颜色、重量或尺寸'
    };
  }
  if (reading.feature === 'authenticity') {
    // “是真的吗”落到材质：有确定材质结论即能确认材质为真；
    // 仅有引用、疑似或完全没有材质结论则不能确认。
    const material = groupClaims(base, part, 'material');
    if (!material.length) {
      return {
        part, status: 'gap', evidence: [],
        note: '证书没有该部件的材质结论，无法确认真伪'
      };
    }
    const firm = material.filter((claim) => claim.mode === 'asserted' || claim.mode === 'denied');
    if (!firm.length) {
      return {
        part, status: 'unknown', evidence: material.map((claim) => claim.claimId),
        note: '证书对材质仅有疑似、引用或选择项表述，不能确认为真品'
      };
    }
    return {
      part, status: 'confirmed', evidence: firm.map((claim) => claim.claimId),
      note: '证书给出确定材质结论，可据此确认材质为真'
    };
  }

  const feature = reading.feature;
  const related = groupClaims(base, part, feature);
  const active = related.filter((claim) => ACTIVE.has(claim.mode));
  // 完全没有该部件该属性的声明才是证书缺项；有声明但都不确定属于证据不足。
  if (!related.length) {
    return {
      part, status: 'gap', evidence: [],
      note: '证书未涉及该部件的' + FEATURE_TEXT[feature] + '项，属于证据缺项'
    };
  }
  if (!active.length) {
    return {
      part, status: 'unknown', evidence: related.map((claim) => claim.claimId),
      note: '证书对该项仅有疑似、引用或不确定表述，无法确认'
    };
  }

  const evidenceIds = active.map((claim) => claim.claimId);

  if (feature === 'treatment') {
    // 处理方式按每个登记处理项分别核对：问“没处理过”要求全部未检出。
    const asserted = active.filter((claim) => claim.mode === 'asserted');
    const denied = active.filter((claim) => claim.mode === 'denied');
    const uncertain = active.filter((claim) =>
      claim.mode === 'uncertain' || claim.mode === 'alternatives');
    if (reading.polarity === 'negative') {
      if (asserted.length) {
        return {
          part, status: 'contradicted', evidence: evidenceIds,
          note: joinNote(asserted.map((claim) => '检出处理：' + claim.values.join('、')))
        };
      }
      if (uncertain.length) {
        return {
          part, status: 'unknown', evidence: evidenceIds,
          note: joinNote([
            ...denied.map((claim) => '未见：' + claim.values.join('、')),
            ...uncertain.map((claim) => '尚不能确认：' + claim.values.join('、'))
          ])
        };
      }
      return {
        part, status: 'confirmed', evidence: evidenceIds,
        note: '已检处理项目均未见检出'
      };
    }
    if (asserted.length) {
      return {
        part, status: 'confirmed', evidence: evidenceIds,
        note: joinNote(asserted.map((claim) => '检出：' + claim.values.join('、')))
      };
    }
    if (denied.length && !uncertain.length) {
      return {
        part, status: 'contradicted', evidence: evidenceIds,
        note: joinNote(denied.map((claim) => '未见：' + claim.values.join('、')))
      };
    }
    return {
      part, status: 'unknown', evidence: evidenceIds,
      note: '证书未能确认具体处理情况'
    };
  }

  if (feature === 'mass' || feature === 'size') {
    const numeric = active.filter((claim) => claim.mode === 'asserted');
    if (!numeric.length) {
      return {
        part, status: 'unknown', evidence: evidenceIds,
        note: '证书没有可用于确认的确定量值'
      };
    }
    return {
      part, status: 'confirmed', evidence: evidenceIds,
      note: '证书给出确定量值区间，可据此回答'
    };
  }

  // 分类型属性：material / origin / appearance。
  const firm = active.filter((claim) => claim.mode === 'asserted' || claim.mode === 'denied');
  if (!firm.length) {
    return {
      part, status: 'unknown', evidence: evidenceIds,
      note: '证书仅有疑似或选择项表述，无法确认'
    };
  }
  const asserted = firm.filter((claim) => claim.mode === 'asserted');
  const denied = firm.filter((claim) => claim.mode === 'denied');
  // 同一部件存在互相排斥的断言值（证书内部冲突）时不能挑一边作答。
  const incompatible = asserted.some((claim, index) =>
    asserted.slice(index + 1).some((other) =>
      claim.values.every((value) =>
        other.values.every((candidate) =>
          !lexicon.entails(value, candidate) && !lexicon.entails(candidate, value)))));
  if (incompatible) {
    return {
      part, status: 'unknown', evidence: evidenceIds,
      note: '证书内部对该属性给出互相排斥的结论，无法任选其一作答'
    };
  }
  if (reading.polarity === 'negative') {
    if (asserted.length) {
      return {
        part, status: 'contradicted', evidence: evidenceIds,
        note: '证书给出了被否认的属性结论'
      };
    }
    return {
      part, status: 'confirmed', evidence: evidenceIds,
      note: '证书未支持被否认的属性'
    };
  }
  if (denied.length && !asserted.length) {
    return {
      part, status: 'contradicted', evidence: evidenceIds,
      note: '证书明确否认该属性'
    };
  }
  return {
    part, status: 'confirmed', evidence: evidenceIds,
    note: '证书结论与所问属性一致'
  };
}

function aggregate(statuses: TargetStatus[], quantifier: Reading['quantifier']): TargetStatus {
  if (!statuses.length) {
    return 'unknown';
  }
  if (quantifier === 'each') {
    if (statuses.every((status) => status === 'confirmed')) {
      return 'confirmed';
    }
    if (statuses.some((status) => status === 'contradicted')) {
      return 'contradicted';
    }
    // 逐个问时，只要有部件缺项就保留 gap，其余部件的确认结论仍在 targets 中给出；
    // 全部已有证据但都不足以下结论时才是 unknown。
    if (statuses.some((status) => status === 'gap')) {
      return 'gap';
    }
    return 'unknown';
  }
  // joint 与 singular：任一硬冲突即冲突；全部确认才确认；
  // 任一缺项且无冲突时整体为 gap（还有部分证书没有覆盖）。
  if (statuses.some((status) => status === 'contradicted')) {
    return 'contradicted';
  }
  if (statuses.every((status) => status === 'confirmed')) {
    return 'confirmed';
  }
  if (statuses.some((status) => status === 'gap')) {
    return 'gap';
  }
  return 'unknown';
}

const OVERALL_TEXT: Record<TargetStatus, string> = {
  confirmed: '可以确认',
  contradicted: '与鉴定结论相冲突',
  unknown: '现有证据不足以确认',
  gap: '证书缺项，暂时无法判断'
};

export function answerReading(
  reading: Reading, base: EvidenceBase, lexicon: Lexicon
): ReadingAnswer {
  const verdicts = reading.targets.map((target) => evaluateTarget(reading, target.part, base, lexicon));
  const overall = aggregate(verdicts.map((verdict) => verdict.status), reading.quantifier);
  return {
    feature: reading.feature,
    quantifier: reading.quantifier,
    polarity: reading.polarity,
    targets: verdicts,
    overall,
    summary: OVERALL_TEXT[overall]
  };
}

/** 比较两种解读的结论是否实质相同（限定结论相同即视为一致）。 */
function sameOutcome(a: ReadingAnswer, b: ReadingAnswer): boolean {
  if (a.overall !== b.overall || a.feature !== b.feature || a.polarity !== b.polarity) {
    return false;
  }
  const leftParts = a.targets.map((target) => target.part).sort();
  const rightParts = b.targets.map((target) => target.part).sort();
  const sameScope = leftParts.length === rightParts.length &&
    leftParts.every((part, index) => part === rightParts[index]);
  // 部件范围相同（逐个问/合起来问的不同解读）：逐部件状态都要一致。
  if (sameScope) {
    const right = new Map(b.targets.map((target) => [target.part, target.status]));
    return a.targets.every((target) => right.get(target.part) === target.status);
  }
  // 部件范围不同（“它”可指主石或配石的替代解读）：只要各自的限定结论一致，
  // 就能在不绑定具体部件的情况下直接给出相同结论，并在 targets 中保留各自证据。
  return true;
}

export interface ReadingEvaluation {
  answers: ReadingAnswer[];
  /** 所有合理解读都得出相同限定结论。 */
  convergent: boolean;
}

/** 收敛的替代解读合并为一个回答，保留每个部件各自的证据。 */
export function mergeConvergent(answers: ReadingAnswer[]): ReadingAnswer {
  const first = answers[0];
  const byPart = new Map<string, TargetVerdict>();
  for (const answer of answers) {
    for (const verdict of answer.targets) {
      const existing = byPart.get(verdict.part);
      if (!existing || (existing.status === 'gap' && verdict.status !== 'gap')) {
        byPart.set(verdict.part, verdict);
      }
    }
  }
  const targets = [...byPart.values()].sort((a, b) => a.part.localeCompare(b.part));
  return {
    feature: first.feature,
    quantifier: first.quantifier,
    polarity: first.polarity,
    targets,
    overall: first.overall,
    summary: OVERALL_TEXT[first.overall]
  };
}

export function evaluateReadings(
  readings: Reading[], base: EvidenceBase, lexicon: Lexicon
): ReadingEvaluation {
  const answers = readings.map((reading) => answerReading(reading, base, lexicon));
  const first = answers[0];
  const convergent = answers.length > 0 && answers.every((answer) => sameOutcome(first, answer));
  return { answers, convergent };
}

export function gapTestsFor(
  answers: ReadingAnswer[]
): AnswerRevision['suggestedTests'] {
  const tests: AnswerRevision['suggestedTests'] = [];
  const seen = new Set<string>();
  for (const answer of answers) {
    if (answer.feature === 'unknown') {
      continue;
    }
    const feature: Feature = answer.feature === 'authenticity' ? 'material' : answer.feature;
    for (const target of answer.targets) {
      if (target.status !== 'gap') {
        continue;
      }
      const key = target.part + '/' + feature;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      const plan = GAP_TESTS[feature];
      tests.push({ part: target.part, feature: answer.feature, test: plan.test, detail: plan.detail });
    }
  }
  return tests;
}

export function undeterminedFor(answers: ReadingAnswer[]): AnswerRevision['undetermined'] {
  const result: AnswerRevision['undetermined'] = [];
  const seen = new Set<string>();
  for (const answer of answers) {
    for (const target of answer.targets) {
      if (target.status === 'confirmed' || target.status === 'contradicted') {
        continue;
      }
      const key = target.part + '/' + answer.feature;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      result.push({ part: target.part, feature: answer.feature, reason: target.note });
    }
  }
  return result;
}

export function evidenceUsedFor(answers: ReadingAnswer[], base: EvidenceBase) {
  const ids = new Set<string>();
  for (const answer of answers) {
    for (const target of answer.targets) {
      for (const id of target.evidence) {
        ids.add(id);
      }
    }
  }
  const versionOf = new Map(base.claims.map((claim) => [claim.claimId, claim.version]));
  return [...ids].sort().map((claimId) => ({
    claimId, version: versionOf.get(claimId) ?? base.versions[0]
  }));
}
