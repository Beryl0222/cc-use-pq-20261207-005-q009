import type { AuditReport } from '../casebook/audit.js';
import { digest } from '../casebook/audit.js';
import type { BatchItem, DictionaryData } from '../io/schema.js';
import { Lexicon } from '../text/lexicon.js';
import { extract } from '../claims/extract.js';
import type { Claim } from '../claims/model.js';
import { parseQuestion } from './parse.js';
import { buildReadings, confirmReading, contextBefore } from './context.js';
import type { DiscourseContext, KnownPart } from './context.js';
import {
  answerReading, evaluateReadings, evidenceUsedFor, gapTestsFor, mergeConvergent, undeterminedFor
} from './answer.js';
import type { EvidenceBase, EvidenceClaim } from './answer.js';
import type {
  AnswerRevision, ConsultEvent, ConsultSession, ConsultTurn, EvidenceSupplement, Reading
} from './model.js';

const FEATURE_LABELS: Record<string, string> = {
  material: '材质', treatment: '处理方式', origin: '产地', appearance: '颜色外观',
  mass: '重量', size: '尺寸', authenticity: '真伪', unknown: '未明确属性'
};

const PART_LABELS: Record<string, string> = {
  item: '整件', main: '主石', accent: '配石', mount: '镶座', chain: '链条'
};

const partLabel = (code: string): string => PART_LABELS[code] ?? code;

export class ConsultationDesk {
  readonly session: ConsultSession;
  private readonly lexicon: Lexicon;
  private readonly originClaims: Claim[];
  private readonly knownParts: Map<string, KnownPart>;

  constructor(report: AuditReport, input: BatchItem, dictionary: DictionaryData) {
    if (report.caseId !== input.caseId ||
      report.input.listingVersion !== input.listingVersion ||
      report.input.certificateVersion !== input.certificateVersion ||
      report.input.listingDigest !== digest(input.listing) ||
      report.input.certificateDigest !== digest(input.certificate)) {
      throw new Error('咨询会话必须绑定同一份核对件与原始报告');
    }
    this.lexicon = new Lexicon(dictionary.revision, dictionary.entries);
    this.originClaims = report.certificate.claims;
    // 回指可合理指向的部件全集，来自商品说明与原始证书中实际出现的部件。
    this.knownParts = new Map();
    for (const claim of [...report.listing.claims, ...report.certificate.claims]) {
      if (claim.part && !this.knownParts.has(claim.part)) {
        this.knownParts.set(claim.part, { binding: claim.scope ?? claim.span });
      }
    }
    this.session = {
      format: 'stone-consult-1',
      caseId: input.caseId,
      dictionaryRevision: dictionary.revision,
      dictionaryDigest: report.input.dictionaryDigest,
      originReport: digest(JSON.stringify(report)),
      listingVersion: input.listingVersion,
      certificateVersion: input.certificateVersion,
      turns: [],
      supplements: []
    };
  }

  private evidenceBase(): EvidenceBase {
    const origin: EvidenceClaim[] = this.originClaims.map((claim) => ({
      claimId: claim.id, version: this.session.certificateVersion,
      part: claim.part, feature: claim.feature, mode: claim.mode,
      values: claim.values, span: claim.span
    }));
    const extra: EvidenceClaim[] = this.session.supplements.flatMap((supplement) => {
      const extraction = extract('certificate', supplement.certificateText, this.lexicon);
      return extraction.claims.map((claim) => ({
        claimId: supplement.supplementId + '/' + claim.id,
        version: supplement.certificateVersion,
        part: claim.part, feature: claim.feature, mode: claim.mode,
        values: claim.values, span: claim.span
      }));
    });
    return {
      versions: [this.session.certificateVersion,
        ...this.session.supplements.map((item) => item.certificateVersion)],
      claims: [...origin, ...extra]
    };
  }

  private discourseBefore(turnIndex: number): DiscourseContext {
    return contextBefore(this.session.turns.slice(0, turnIndex).map((turn) => ({
      question: turn.question, readings: turn.readings, confirmedReading: turn.confirmedReading
    })), this.knownParts);
  }

  /** 依据当时可用证据出具一轮回答；同一轮重复调用会生成新的修订而不覆盖旧答复。 */
  private issueRevision(turn: ConsultTurn): AnswerRevision {
    const base = this.evidenceBase();
    const activeReadings = turn.confirmedReading ? [turn.confirmedReading] : turn.readings;

    // 指称无法绑定或没有任何候选解读：必须先确认所指，不能凭空作答。
    if (!activeReadings.length) {
      const revision: AnswerRevision = {
        revision: turn.revisions.length + 1,
        evidenceVersions: [...base.versions],
        status: 'clarification',
        clarification: {
          question: turn.clarificationPoints[0] ?? '请确认问句所指的部件后再作答',
          candidates: []
        },
        suggestedTests: [],
        evidenceUsed: [],
        undetermined: []
      };
      turn.revisions.push(revision);
      return revision;
    }

    const { answers, convergent } = evaluateReadings(activeReadings, base, this.lexicon);
    // 属性无法识别时不能凭空作答，必须先确认所问属性。
    const hasUnknownFeature = activeReadings.some((reading) => reading.feature === 'unknown');

    // 已澄清或所有解读收敛到相同限定结论时直接回答。
    if (!hasUnknownFeature && (turn.confirmedReading || (convergent && activeReadings.length > 0))) {
      const chosen = turn.confirmedReading ? answerReading(turn.confirmedReading, base, this.lexicon)
        : mergeConvergent(answers);
      const revision: AnswerRevision = {
        revision: turn.revisions.length + 1,
        evidenceVersions: [...base.versions],
        status: 'answered',
        answer: chosen,
        suggestedTests: gapTestsFor([chosen]),
        evidenceUsed: evidenceUsedFor([chosen], base),
        undetermined: undeterminedFor([chosen])
      };
      turn.revisions.push(revision);
      return revision;
    }

    // 解读会改变答案：说明还要确认什么，不硬选最近出现的部件。
    const candidates = activeReadings.map((reading, index) => ({
      targets: reading.targets.map((target) => ({ part: target.part, how: target.how })),
      feature: reading.feature,
      quantifier: reading.quantifier,
      overall: answers[index].overall
    }));
    const revision: AnswerRevision = {
      revision: turn.revisions.length + 1,
      evidenceVersions: [...base.versions],
      status: 'clarification',
      clarification: {
        question: this.clarificationQuestion(turn, activeReadings),
        candidates
      },
      suggestedTests: gapTestsFor(answers),
      evidenceUsed: evidenceUsedFor(answers, base),
      undetermined: undeterminedFor(answers)
    };
    turn.revisions.push(revision);
    return revision;
  }

  private clarificationQuestion(turn: ConsultTurn, readings: Reading[]): string {
    if (turn.question.unknownCues.length) {
      return '请确认要核对的属性（材质、处理、产地、颜色、重量或尺寸）';
    }
    const features = [...new Set(readings.map((reading) => reading.feature))];
    const scopes = new Set(readings.map((reading) =>
      reading.targets.map((target) => target.part).sort().join('+')));
    if (features.length > 1) {
      return '请确认本次要核对的属性：' +
        features.map((feature) => FEATURE_LABELS[feature] ?? feature).join('、');
    }
    if (scopes.size > 1) {
      const parts = [...new Set(readings.flatMap((reading) =>
        reading.targets.map((target) => target.part)))];
      return '请确认问句所指的部件：' + parts.map(partLabel).join('、');
    }
    return '请确认问句的具体所指后再作答';
  }

  /** 补充鉴定到达后，每一轮都按原问句与已确认语境再核对一次，旧修订保留。 */
  private reevaluateAll(): void {
    for (const turn of this.session.turns) {
      // 已澄清轮次沿用确认解读；未澄清轮次保留全部候选解读。
      this.issueRevision(turn);
    }
  }

  handle(event: ConsultEvent, line: number): AnswerRevision | undefined {
    if (event.caseId !== this.session.caseId) {
      throw new Error('咨询事件与会话核对件不一致：' + event.caseId);
    }
    if (event.type === 'supplement') {
      if (this.session.supplements.some((item) => item.supplementId === event.supplementId)) {
        throw new Error('补充鉴定编号重复：' + event.supplementId);
      }
      if (this.session.supplements.some((item) => item.certificateVersion === event.certificateVersion) ||
        event.certificateVersion === this.session.certificateVersion) {
        throw new Error('补充鉴定版本与已有证据冲突：' + event.certificateVersion);
      }
      const supplement: EvidenceSupplement = {
        supplementId: event.supplementId,
        certificateVersion: event.certificateVersion,
        certificateText: event.certificate,
        certificateDigest: digest(event.certificate),
        receivedLine: line
      };
      this.session.supplements.push(supplement);
      // 新报告先到、澄清后到也能继续问答：对所有轮次补充新修订。
      this.reevaluateAll();
      return undefined;
    }

    if (event.type === 'question') {
      if (this.session.turns.some((turn) => turn.turn === event.turn)) {
        throw new Error('咨询轮次编号重复：' + event.turn);
      }
      const shape = parseQuestion(event.text, this.lexicon);
      const context = this.discourseBefore(this.session.turns.length);
      const result = buildReadings(shape, context);
      const turn: ConsultTurn = {
        turn: event.turn, question: shape, originLine: line,
        state: 'open', readings: result.readings,
        clarificationPoints: result.clarificationPoints, revisions: []
      };
      this.session.turns.push(turn);
      return this.issueRevision(turn);
    }

    // clarification
    const turn = this.session.turns.find((item) => item.turn === event.turn);
    if (!turn) {
      throw new Error('澄清指向尚未受理的咨询轮次：' + event.turn);
    }
    if (turn.readings.some((reading) => reading.feature === 'unknown')) {
      throw new Error('该问句尚未明确要核对的属性，澄清部件不能代替属性确认：' + event.turn);
    }
    turn.confirmedReading = confirmReading(turn.readings, event.parts);
    turn.state = 'resolved';
    return this.issueRevision(turn);
  }

  /** 供测试与工作台查看当前语境，不参与序列化。 */
  snapshotContext(): DiscourseContext {
    return contextBefore(this.session.turns.map((turn) => ({
      question: turn.question, readings: turn.readings, confirmedReading: turn.confirmedReading
    })), this.knownParts);
  }
}
