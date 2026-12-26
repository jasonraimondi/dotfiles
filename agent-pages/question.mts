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
  /** Left out when there is none, as in a question stored before a brief could hold one. */
  panel?: Peer[];
};

const CONFIDENCE = ['high', 'medium', 'low'];

/** Refuses a field of the wrong type, as a brief does. */
const strict = { text, optionalText, flag: optionalFlag, evidence: line };

/** Takes an optional field of the wrong type as left out, as a grill always has. */
export const lenient: typeof strict = {
  text(from, key, at) {
    const value = from[key];
    if (typeof value !== 'string' || value === '') throw new InputError(`${at}${key} must be a non-empty string`);
    return value;
  },
  optionalText(from, key) {
    const value = from[key];
    return typeof value === 'string' ? value : '';
  },
  flag: (from, key) => from[key] === true,
  evidence(value, at) {
    if (typeof value !== 'string') throw new InputError(`${at} must be a string`);
    return value;
  },
};

function parsePeer(value: unknown, at: string, read: typeof strict): Peer {
  const p = record(value, at);
  const where = `${at}.`;
  const { confidence } = p;
  if (confidence !== undefined && !CONFIDENCE.includes(confidence as string)) {
    throw new InputError(`${where}confidence must be high, medium or low`);
  }
  return {
    name: read.text(p, 'name', where),
    answer: read.text(p, 'answer', where),
    confidence: (confidence as string | undefined) ?? '',
    reason: read.optionalText(p, 'reason', where),
    evidence: list(p, 'evidence', where, read.evidence),
  };
}

export function parseQuestion(value: unknown, at: string, read = strict): Question {
  const q = record(value, at);
  const id = read.text(q, 'id', `${at}.`);
  const where = `${at} ("${id}").`;
  const options = list(q, 'options', where, (entry, optionAt): Option => {
    const o = record(entry, optionAt);
    return {
      label: read.text(o, 'label', `${optionAt}.`),
      description: read.optionalText(o, 'description', `${optionAt}.`),
      recommended: read.flag(o, 'recommended', `${optionAt}.`),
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
  const panel = list(q, 'panel', where, (entry, peerAt) => parsePeer(entry, peerAt, read));
  return {
    id,
    header: read.optionalText(q, 'header', where),
    question: read.text(q, 'question', where),
    context: list(q, 'context', where, parseContext),
    options,
    multiSelect: read.flag(q, 'multiSelect', where),
    escalated: read.flag(q, 'escalated', where),
    ...(panel.length ? { panel } : {}),
  };
}
