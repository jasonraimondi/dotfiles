import { z } from 'zod';
import { type Context, parseContext } from './excerpt.mts';
import { list, object, optionalFlag, optionalText, parse, readBy, text } from './schema.mts';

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

type Fields = Record<'text' | 'optionalText' | 'evidence', z.ZodType<string>> & { flag: z.ZodType<boolean> };

function questionSchema(read: Fields): z.ZodType<Question> {
  const option = object({ label: read.text, description: read.optionalText, recommended: read.flag });
  const options = list(option).superRefine((all, ctx) => {
    if (all.length < 2 || all.length > 4) return ctx.addIssue(`needs 2 to 4 options, not ${all.length}`);
    if (new Set(all.map((o) => o.label)).size !== all.length) return ctx.addIssue('have duplicate labels');
    const recommended = all.filter((o) => o.recommended).length;
    if (recommended !== 1) ctx.addIssue(`need exactly one recommended option, not ${recommended}`);
  });
  const peer = object({
    name: read.text,
    answer: read.text,
    confidence: z.enum(['high', 'medium', 'low', ''], 'must be high, medium or low').default(''),
    reason: read.optionalText,
    evidence: list(read.evidence),
  });
  return object({
    id: read.text,
    header: read.optionalText,
    question: read.text,
    context: list(readBy(parseContext)),
    options,
    multiSelect: read.flag,
    escalated: read.flag,
    panel: list(peer),
  }).transform(({ panel, ...question }) => panel.length ? { ...question, panel } : question);
}

/** Refuses a field of the wrong type, as a brief does. */
const strict = questionSchema({ text, optionalText, flag: optionalFlag, evidence: text });

/** Takes an optional field of the wrong type as left out, as a grill always has. */
export const lenient = questionSchema({
  text: z.string('must be a non-empty string').min(1, { error: 'must be a non-empty string', abort: true }),
  optionalText: z.string().catch(''),
  flag: z.boolean().catch(false),
  evidence: z.string('must be a string'),
});

export function parseQuestion(value: unknown, at: string, schema = strict): Question {
  const id = text.safeParse((value as { id?: unknown } | null | undefined)?.id);
  return parse(schema, value, id.success ? `${at} ("${id.data}")` : at);
}
