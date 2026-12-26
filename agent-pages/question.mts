import { type Context, parseContext } from './excerpt.mts';
import { line, list, optionalFlag, optionalText, record, text } from './fields.mts';
import { InputError } from './http.mts';

type Option = { label: string; description: string; recommended: boolean };
/** Another agent's answer to a question, shown above the options. */
export type Peer = {
  name: string;
  answer: string;
  confidence: string;
  reason: string;
  evidence: string[];
};
export type Question = {
  id: string;
  header: string;
  question: string;
  context: Context[];
  options: Option[];
  multiSelect: boolean;
  escalated: boolean;
  /** Left out when there is none, so a question stored before a brief could hold one still compares equal. */
  panel?: Peer[];
};

const CONFIDENCE = ['high', 'medium', 'low'];

const textOrEmpty = (from: Record<string, unknown>, key: string, at: string) =>
  from[key] === '' ? '' : optionalText(from, key, at);

function parsePeer(value: unknown, at: string): Peer {
  const p = record(value, at);
  const where = `${at}.`;
  const confidence = textOrEmpty(p, 'confidence', where);
  if (confidence && !CONFIDENCE.includes(confidence)) {
    throw new InputError(`${where}confidence must be high, medium or low`);
  }
  return {
    name: text(p, 'name', where),
    answer: text(p, 'answer', where),
    confidence,
    reason: textOrEmpty(p, 'reason', where),
    evidence: list(p, 'evidence', where, line),
  };
}

export function parseQuestion(value: unknown, at: string): Question {
  const q = record(value, at);
  const id = text(q, 'id', `${at}.`);
  const where = `${at} ("${id}").`;
  const options = list(q, 'options', where, (entry, optionAt): Option => {
    const o = record(entry, optionAt);
    return {
      label: text(o, 'label', `${optionAt}.`),
      description: textOrEmpty(o, 'description', `${optionAt}.`),
      recommended: optionalFlag(o, 'recommended', `${optionAt}.`),
    };
  });
  if (options.length < 2 || options.length > 4) {
    throw new InputError(`${where}options needs 2 to 4 options, not ${options.length}`);
  }
  if (new Set(options.map((o) => o.label)).size !== options.length) {
    throw new InputError(`${where}options have duplicate labels`);
  }
  const recommended = options.filter((o) => o.recommended).length;
  if (recommended !== 1) {
    throw new InputError(`${where}options need exactly one recommended option, not ${recommended}`);
  }
  const panel = list(q, 'panel', where, parsePeer);
  return {
    id,
    header: textOrEmpty(q, 'header', where),
    question: text(q, 'question', where),
    context: list(q, 'context', where, parseContext),
    options,
    multiSelect: optionalFlag(q, 'multiSelect', where),
    escalated: optionalFlag(q, 'escalated', where),
    ...(panel.length ? { panel } : {}),
  };
}
