import type { Feature } from '../text/lexicon.js';
import type { Span } from '../text/source.js';

/**
 * 咨询问句可问及的属性。除词表登记的属性外，
 * “真的吗/是不是真的”单独作为真伪问题处理；
 * unknown 表示问句没有可识别属性，需先确认问的是什么。
 */
export type ConsultFeature = Feature | 'authenticity' | 'unknown';

/**
 * 问句的提问范围。
 * each    逐个问（哪一颗、分别）
 * joint   合起来问（这两个都、是否都）
 * singular 只问其中一颗（这一颗、它）
 */
export type Quantifier = 'each' | 'joint' | 'singular';

/** 问句的判断方向：negative 问“是否没有/未”，positive 问“是否有/是”。 */
export type Polarity = 'positive' | 'negative';

/** 问句中出现的部件指称。 */
export interface TargetExpression {
  /** 指称词在标准问句中的位置。 */
  span: Span;
  /** named 显式部件名；anaphor 代词回指；demonstrative 指示词（这/那）。 */
  kind: 'named' | 'anaphor' | 'demonstrative';
  /** 显式部件名时给出词表部件编号。 */
  code?: string;
  /** 复数/集合指称，如“这两个、这些、它们”。 */
  plural: boolean;
}

/** 问句提及的属性线索。 */
export interface FeatureCue {
  feature: ConsultFeature;
  span: Span;
  /** true 为显式属性词（处理、材质、产地等），false 为词表内具体术语触发。 */
  explicit: boolean;
}

/** 解析后的问句结构。 */
export interface QuestionShape {
  /** 原问句（保留输入原文）。 */
  original: string;
  /** 标准化后的问句。 */
  canonical: string;
  targets: TargetExpression[];
  features: FeatureCue[];
  quantifier: Quantifier;
  polarity: Polarity;
  /** 用于解释判断的提示词位置。 */
  cueSpans: Span[];
  /** 未能识别的属性线索，需要向用户确认所问属性。 */
  unknownCues: Span[];
}

/** 一条被绑定到具体部件的指称。 */
export interface ResolvedTarget {
  /** 指称在问句中的序号，与 QuestionShape.targets 对齐。 */
  index: number;
  part: string;
  /** 绑定依据的原文位置（显式部件名或回指语境中的部件词）。 */
  binding: Span;
  /** 绑定方式：named 显式命名；anaphor 语境回指；inherited 语境默认。 */
  how: 'named' | 'anaphor' | 'inherited';
}

/** 问句的一种合理解读。 */
export interface Reading {
  feature: ConsultFeature;
  quantifier: Quantifier;
  polarity: Polarity;
  targets: ResolvedTarget[];
}

/** 单个部件单项属性的核对状态。 */
export type TargetStatus = 'confirmed' | 'contradicted' | 'unknown' | 'gap';

/** 带证据的部件级核对结果。 */
export interface TargetVerdict {
  part: string;
  status: TargetStatus;
  /** 引用的鉴定声明编号，按来源文档分组。 */
  evidence: string[];
  /** 无法确认或证书缺项时的说明。 */
  note: string;
}

/** 单条解读层面的回答。 */
export interface ReadingAnswer {
  feature: ConsultFeature;
  quantifier: Quantifier;
  polarity: Polarity;
  targets: TargetVerdict[];
  /** 该解读的整体限定结论。 */
  overall: TargetStatus;
  /** 整体结论的中文说明。 */
  summary: string;
}

/** 一条回答修订。旧修订保留，可追溯。 */
export interface AnswerRevision {
  revision: number;
  /** 出具该修订时已合并的鉴定文档版本（原始报告 + 补充件）。 */
  evidenceVersions: string[];
  status: 'answered' | 'clarification';
  /** 直接回答时给出的限定结论。 */
  answer?: ReadingAnswer;
  /** 需要澄清时说明还要确认什么。 */
  clarification?: {
    question: string;
    /** 不同解读的候选，供工作台或用户区分。 */
    candidates: Array<{
      targets: Array<{ part: string; how: ResolvedTarget['how'] }>;
      feature: ConsultFeature;
      quantifier: Quantifier;
      overall: TargetStatus;
    }>;
  };
  /** 证书缺项时，可供下一次核验的检测信息。 */
  suggestedTests: Array<{ part: string; feature: ConsultFeature; test: string; detail: string }>;
  /** 本次回答实际引用的证据编号及其来源版本。 */
  evidenceUsed: Array<{ claimId: string; version: string }>;
  /** 仍无法判断的部件及属性。 */
  undetermined: Array<{ part: string; feature: ConsultFeature; reason: string }>;
}

/** 咨询会话中的一轮。 */
export interface ConsultTurn {
  turn: number;
  question: QuestionShape;
  /** 触发该轮问句的事件行号。 */
  originLine: number;
  state: 'open' | 'resolved';
  readings: Reading[];
  /** 生成候选解读时记录的澄清要点（属性不明、指称无法绑定、组合截断等）。 */
  clarificationPoints: string[];
  /** 历次回答，按出具顺序保留；旧答复仍可查。 */
  revisions: AnswerRevision[];
  /** 澄清后确认的唯一解读。 */
  confirmedReading?: Reading;
}

/** 会话期间追加的鉴定依据。 */
export interface EvidenceSupplement {
  supplementId: string;
  certificateVersion: string;
  certificateText: string;
  certificateDigest: string;
  receivedLine: number;
}

/** 一个核对件下的整场咨询。 */
export interface ConsultSession {
  format: 'stone-consult-1';
  caseId: string;
  dictionaryRevision: string;
  dictionaryDigest: string;
  originReport: string;
  listingVersion: string;
  certificateVersion: string;
  turns: ConsultTurn[];
  supplements: EvidenceSupplement[];
}

/** 咨询事件输入。 */
export type ConsultEvent =
  | { type: 'question'; caseId: string; turn: number; text: string }
  | { type: 'supplement'; caseId: string; supplementId: string;
      certificateVersion: string; certificate: string }
  | { type: 'clarification'; caseId: string; turn: number; parts: string[] };
