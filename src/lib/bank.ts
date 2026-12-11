import 'server-only';

import bankData from '../../data/bank/translations.json';
import type { BankExamOption, Sentence } from './types';

export interface BankSentence {
  id: string;
  level: 'cet4' | 'cet6';
  exam: string;
  paper: number;
  seq: number;
  source: string;
  hints: string[];
  vocab: string[];
  sourceFile: string;
  extractedBy: string;
}

export const bankMeta = bankData.meta;

const rawSentences = bankData.sentences as unknown as BankSentence[];

/** 真题 Translation 段均为汉译英；参考英译由批改模型生成。 */
export const bankSentences: Sentence[] = rawSentences.map((sentence) => ({
  id: sentence.id,
  text: sentence.source,
  direction: 'zh-en',
  difficulty: sentence.level === 'cet4' ? 'cet4' : 'cet6',
  zhReference: sentence.source,
  vocab: sentence.vocab,
  hints: sentence.hints,
  exam: sentence.exam,
  paper: sentence.paper,
  level: sentence.level,
}));

const examLevels = new Map<string, Set<'cet4' | 'cet6'>>();
let cet4Count = 0;
let cet6Count = 0;
let withHintsCount = 0;

for (const sentence of bankSentences) {
  if (!sentence.exam || !sentence.level) continue;
  const levels = examLevels.get(sentence.exam) ?? new Set();
  levels.add(sentence.level);
  examLevels.set(sentence.exam, levels);
  if (sentence.level === 'cet4') cet4Count++;
  if (sentence.level === 'cet6') cet6Count++;
  if ((sentence.hints?.length ?? 0) > 0) withHintsCount++;
}

export const bankExams = [...examLevels.keys()].sort();

export const bankExamOptions: BankExamOption[] = bankExams.map((exam) => {
  const levels = [...(examLevels.get(exam) ?? [])].sort();
  const tag = levels.map((level) => (level === 'cet4' ? '四级' : '六级')).join('/');
  return { value: exam, label: `${exam} ${tag}` };
});

export const bankStats = {
  sentences: bankSentences.length,
  papers: bankMeta.papers as number,
  cet4: cet4Count,
  cet6: cet6Count,
  withHints: withHintsCount,
};
