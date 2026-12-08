import { Source } from '../text/source.js';
import type { Span } from '../text/source.js';
import type { Lexicon } from '../text/lexicon.js';
import type {
  ConsultFeature, FeatureCue, Polarity, QuestionShape, Quantifier, TargetExpression
} from './model.js';

interface Mark {
  start: number;
  end: number;
}

interface DemoMark extends Mark {
  plural: boolean;
  pronominal: boolean;
}

/** 复数指示：这两个、那些、它们、两颗……量词前必须有明确复数标记。 */
const pluralDemo = /(?:这|那)(?:些|两|二|三|四|五|六|七|八|九|十|\d+)(?:颗|个|粒|只|条)?/y;
const pluralPronoun = /(?:它们|他们|她们|这俩|那俩)/y;
const pluralCount = /(?:两|二|三|四|五|六|七|八|九|十|\d+)(?:颗|个|粒|只|条)/y;
/** 单数指示：这颗、这个、那、它、其、该…… */
const singularDemo = /(?:这|那)(?:一)?(?:颗|个|粒|只|条)?/y;
const singularPronoun = /(?:它|其|该)/y;

const eachMark = /(?:哪(?:一|两|几|些)?(?:颗|个|粒|只|条)?|分别|各自|逐个|逐一)/y;
const jointMark = /(?:全都|全部|均|都|一起|共同|双双)/y;

const negation = /(?:没有|没|未经|未作|未做|未|并无|并非|并不是|不是|不|无|非)/y;
const negationGlobal = new RegExp(negation.source, 'g');

interface GenericCue {
  feature: ConsultFeature;
  pattern: RegExp;
}

/** 显式属性词到属性的映射。 */
const genericCues: GenericCue[] = [
  { feature: 'authenticity', pattern: /(?:是不是真的|是真的|真的吗|真的么|真的|真假|真品|正品)/y },
  { feature: 'treatment', pattern: /(?:处理方式|处理情况|处理过|做过|优化处理|处理|优化)/y },
  { feature: 'material', pattern: /(?:材质|材料|成分|用料)/y },
  { feature: 'origin', pattern: /(?:产地|来源|出处)/y },
  { feature: 'appearance', pattern: /(?:颜色|色泽|色彩|外观)/y },
  { feature: 'mass', pattern: /(?:重量|多重|克重)/y },
  { feature: 'size', pattern: /(?:尺寸|大小|直径|厚度|规格)/y }
];

function matchAt(text: string, pattern: RegExp, start: number): Mark | undefined {
  pattern.lastIndex = start;
  const found = pattern.exec(text);
  if (!found || found.index !== start) {
    return undefined;
  }
  return { start, end: start + found[0].length };
}

function marksIn(text: string, pattern: RegExp): Mark[] {
  const found: Mark[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const mark = matchAt(text, pattern, i);
    if (mark) {
      found.push(mark);
      i = mark.end - 1;
    }
  }
  return found;
}

/** 取窗口内、位于属性线索之前的否定词。 */
function polarityBefore(text: string, point: number): { polarity: Polarity; span?: Span } {
  const windowStart = Math.max(0, point - 8);
  const prefix = text.slice(windowStart, point);
  const matches = [...prefix.matchAll(new RegExp(negation.source, 'g'))];
  const last = matches.at(-1);
  if (!last) {
    return { polarity: 'positive' };
  }
  const start = windowStart + last.index!;
  return { polarity: 'negative', span: { start, end: start + last[0].length, text: last[0] } };
}

function demoMarks(text: string): DemoMark[] {
  const found: DemoMark[] = [];
  for (let i = 0; i < text.length; i += 1) {
    let mark: DemoMark | undefined;
    // 代词优先于裸指示词，避免“那它”里的“它”被前面的“那”吞掉。
    const plural = matchAt(text, pluralPronoun, i) ?? matchAt(text, pluralDemo, i) ??
      matchAt(text, pluralCount, i);
    if (plural) {
      mark = { ...plural, plural: true, pronominal: matchAt(text, pluralPronoun, i) !== undefined };
    } else {
      const single = matchAt(text, singularPronoun, i) ?? matchAt(text, singularDemo, i);
      if (single) {
        mark = { ...single, plural: false, pronominal: matchAt(text, singularPronoun, i) !== undefined };
      }
    }
    if (mark) {
      found.push(mark);
      i = mark.end - 1;
    }
  }
  return found;
}

export function parseQuestion(raw: string, lexicon: Lexicon): QuestionShape {
  if (!raw.trim()) {
    throw new Error('咨询问句不能为空');
  }
  const source = new Source(raw);
  const text = source.value;
  const cueSpans: Span[] = [];

  // 1. 部件名（词表显式登记）。
  const terms = lexicon.scan(text);
  const partTerms = terms.filter((term) => term.kind === 'part' && term.candidates.length === 1);
  const featureTerms = terms.filter((term): term is typeof term & { kind: ConsultFeature } =>
    term.kind !== 'part');

  // 2. 指示与回指词。
  const demos = demoMarks(text);

  // 指示词的归并规则：
  // 1) 指示词后紧贴部件名（“这颗主石”“这条里的配石”）归为显式命名，指示词仅作提示；
  //    中间隔着代词或并列连接（“那它和主石”）时不并入，部件属于另一个指称。
  // 2) 非代词的裸指示词紧邻代词（“那它”）只作连接提示，代词才是真正指称。
  const absorbed = new Set<DemoMark>();
  const targets: TargetExpression[] = [];
  for (const demo of demos) {
    const gap = text.slice(demo.end, partTerms.find((term) => term.start >= demo.end)?.start ?? demo.end);
    const attachedNamed = partTerms.find((term) => term.start >= demo.end &&
      term.start <= demo.end + 6 && !/[和与及、，,]|它|其|该/.test(gap));
    const adjacentPronoun = !demo.pronominal &&
      demos.find((other) => other.pronominal && other.start === demo.end);
    if (attachedNamed || adjacentPronoun) {
      absorbed.add(demo);
      cueSpans.push(source.span(demo.start, demo.end));
    }
  }
  for (const demo of demos) {
    if (absorbed.has(demo)) {
      continue;
    }
    targets.push({
      span: source.span(demo.start, demo.end),
      kind: demo.pronominal ? 'anaphor' : 'demonstrative',
      plural: demo.plural
    });
  }
  for (const term of partTerms) {
    targets.push({
      span: source.span(term.start, term.end), kind: 'named', code: term.code, plural: false
    });
  }
  targets.sort((a, b) => a.span.start - b.span.start);

  // 3. 属性线索：先显式属性词，再用词表具体术语补充。
  const features: FeatureCue[] = [];
  const occupied: Array<[number, number]> = [];
  for (const cue of genericCues) {
    for (const mark of marksIn(text, cue.pattern)) {
      if (occupied.some(([start, end]) => mark.start < end && start < mark.end)) {
        continue;
      }
      occupied.push([mark.start, mark.end]);
      features.push({ feature: cue.feature, span: source.span(mark.start, mark.end), explicit: true });
      const lead = polarityBefore(text, mark.start);
      if (lead.span) {
        cueSpans.push(lead.span);
      }
    }
  }
  for (const term of featureTerms) {
    if (occupied.some(([start, end]) => term.start < end && start < term.end)) {
      continue;
    }
    occupied.push([term.start, term.end]);
    features.push({
      feature: term.kind, span: source.span(term.start, term.end), explicit: false
    });
  }

  // 4. 提问范围。
  const eachHits = marksIn(text, eachMark);
  const jointHits = marksIn(text, jointMark);
  let quantifier: Quantifier = 'singular';
  if (eachHits.length) {
    quantifier = 'each';
    for (const mark of eachHits) {
      cueSpans.push(source.span(mark.start, mark.end));
    }
  } else if (jointHits.length || targets.some((target) => target.plural)) {
    quantifier = 'joint';
    for (const mark of jointHits) {
      cueSpans.push(source.span(mark.start, mark.end));
    }
  }

  // 5. 整体极性：任一属性线索处于否定窗口内即为否定提问。
  let polarity: Polarity = 'positive';
  for (const cue of features) {
    if (polarityBefore(text, cue.span.start).polarity === 'negative') {
      polarity = 'negative';
      break;
    }
  }
  if (polarity === 'positive' && negationGlobal.test(text) && features.length) {
    polarity = 'negative';
  }

  // 6. 完全没有属性线索时记录未知属性，交由解读环节澄清。
  const unknownCues: Span[] = [];
  if (!features.length) {
    unknownCues.push(source.span(0, text.length));
  }

  return {
    original: raw, canonical: text, targets, features,
    quantifier, polarity, cueSpans, unknownCues
  };
}
