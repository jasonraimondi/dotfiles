import { type Attachment, type AttachmentView, isAttachment } from '../attach.mts';
import { draftText } from '../answer.mjs';
import { ticketWarning } from '../linear.mts';
import { THREAD_WARNING } from '../slack/thread.mts';
import { pictureLines } from '../pictures.mts';
import { attachmentLines, written } from '../written.mts';
import {
  type Action, type Brief, type BriefQuestion, type Concern, type Decision, decisionsOf, figuresOf, itemsOf, settledKey, type Workstream,
} from './brief.mts';
import type { Entry } from './conversation.mts';
import type { SentWorkstream, Submission } from './server.mts';

export type Answered = { n: number; submission: Submission; briefNumber: number; brief: Brief };

const UNDECIDED = 'none, still undecided';

/** What the user sent for one item or decision, with the item in the words of the brief he read, under the key of the desk. */
type Reply = { ws: Workstream; key: string } & (
  | { kind: 'action'; item: Action; answer: SentWorkstream['actions'][number] }
  | { kind: 'question'; item: BriefQuestion; answer: SentWorkstream['answers'][number] }
  | { kind: 'concern'; item: Concern; answer: SentWorkstream['concerns'][number] }
  | { kind: 'decision'; item: Decision['item']; answer: NonNullable<SentWorkstream['vetoes']>[number] }
);

/** All that a submission answers, in the order of the page. */
function repliesOf({ submission, brief }: Answered): Reply[] {
  return submission.workstreams.flatMap((sent) => {
    const ws = brief.workstreams.find((w) => w.id === sent.id)!;
    const answers = { action: sent.actions, question: sent.answers, concern: sent.concerns, decision: sent.vetoes ?? [] };
    return [...itemsOf(ws), ...decisionsOf(ws)].flatMap(({ kind, item }) => {
      const answer = answers[kind].find((a) => a.id === item.id);
      if (!answer) return [];
      const key = kind === 'decision' ? settledKey(ws, item) : `${ws.id}/${item.id}`;
      return [{ ws, key, kind, item, answer } as Reply];
    });
  });
}

/** One answer that the brief no longer shows, as the page lists it. */
export type PastAnswer = {
  key: string;
  at: string;
  title: string;
  text: string;
  proposal?: string;
  answer: string[];
  notes: string;
  /** The text of the user, only when he edited the message. */
  message?: string;
  /** What he approved for Linear, or his edit of what he did not: a comment for `ticket`, or a new ticket without one. */
  comment?: { ticket?: string; text: string; isApproved: boolean };
  attachments?: (Attachment | AttachmentView)[];
};

const safeAttachments = (value: unknown): Attachment[] =>
  Array.isArray(value) ? value.filter(isAttachment) : [];

function pastAnswer({ kind, item, answer }: Reply): Omit<PastAnswer, 'key' | 'at'> {
  switch (kind) {
    case 'action': {
      const { done, notes, message, attachments } = answer;
      const files = safeAttachments(attachments);
      return {
        title: item.text, text: '', answer: done ? ['Done'] : [],
        notes: typeof notes === 'string' ? notes : '',
        ...(typeof message === 'string' && { message }),
        ...(files.length && { attachments: files }),
      };
    }
    case 'question': {
      const { selected, unclear, notes, attachments, approved, message } = answer;
      const picked = Array.isArray(selected) ? selected.filter((s): s is string => typeof s === 'string') : [];
      const files = safeAttachments(attachments);
      const comment = approved ? draftText(approved) : message;
      return {
        title: item.header, text: item.question, answer: unclear ? ['Asked to explain'] : picked,
        notes: typeof notes === 'string' ? notes : '',
        ...(item.draft && typeof comment === 'string' && { comment: { ...('ticket' in item.draft && { ticket: item.draft.ticket }), text: comment, isApproved: approved !== undefined } }),
        ...(files.length && { attachments: files }),
      };
    }
    case 'concern': {
      const { response, notes, attachments } = answer;
      const files = safeAttachments(attachments);
      return {
        title: item.title, text: '', proposal: item.proposal,
        answer: typeof response === 'string' && response ? [response] : [],
        notes: typeof notes === 'string' ? notes : '',
        ...(files.length && { attachments: files }),
      };
    }
    case 'decision':
      return {
        title: item.decision, text: item.reason, answer: ['Vetoed'],
        notes: typeof answer.reason === 'string' ? answer.reason : '',
      };
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

/** The answers of one submission in a workstream, without those whose key `isPast` refuses. */
export function pastAnswers(answered: Answered, workstream: string, isPast: (key: string) => boolean): PastAnswer[] {
  const { n, submission: { submittedAt } } = answered;
  return repliesOf(answered)
    .filter(({ ws, key }) => ws.id === workstream && isPast(key))
    .map((reply) => ({ key: `${n}/${reply.key}`, at: submittedAt, ...pastAnswer(reply) }));
}

/** What `log` prints for one submission: each item he answered and decision he vetoed, in the words of the brief he read. */
export function submissionLog(answered: Answered): string {
  const { n, submission, briefNumber, brief } = answered;
  const out = [`## Submission ${n}, ${submission.submittedAt}, on brief ${briefNumber}`, ''];
  const { message } = submission;
  if (message) {
    const name = brief.workstreams.find((ws) => ws.id === message.workstream)?.name ?? message.workstream;
    const { ticket, thread, unlinked } = message;
    out.push(
      `### Message on ${name}`, '', `- Mode: ${message.mode}${message.size ? `, ${message.size}` : ''}${message.place ? `, ${message.place === 'local' ? 'on this Mac' : 'in Linear'}` : ''}`,
      ...(ticket ? [`- Ticket: ${ticket.id}, ${'url' in ticket ? ticket.url : ticket.file}. ${ticketWarning(ticket)}`] : []),
      ...(thread ? [`- Slack thread: ${thread.id}, ${thread.url}. ${THREAD_WARNING}`] : []),
      ...(unlinked ? [`- Took back the link to the Slack thread ${unlinked.id}`] : []),
      ...written('Text', message.text), ...attachmentLines(message.attachments), '',
    );
  }
  if (submission.notes.trim()) out.push(...written('Note', submission.notes), ...attachmentLines(submission.attachments), '');
  for (const { ws, kind, item, answer } of repliesOf(answered)) {
    const pictures = kind === 'decision' ? [] : pictureLines(figuresOf(item));
    switch (kind) {
      case 'action': {
        out.push(`### ${ws.name}: ${item.text}`, '', ...pictures, `- Done: ${answer.done ? 'yes' : 'no'}`);
        out.push(
          ...written('Notes', answer.notes),
          ...attachmentLines(answer.attachments),
          ...written('Message, edited by the user', answer.message),
          '',
        );
        break;
      }
      case 'question': {
        const { selected, unclear, approved, message } = answer;
        const rejected = item.options
          .filter((o) => !selected.includes(o.label))
          .map((o) => (o.recommended ? `${o.label} (recommended)` : o.label));
        out.push(`### ${ws.name}: ${item.header || item.id}`, '', item.question, '');
        const choice = unclear ? 'unclear, so ask again' : selected.join(', ') || UNDECIDED;
        out.push(...pictures, `- Choice: ${choice}`);
        if (approved) out.push(...written('ticket' in approved ? `Comment for ${approved.ticket}, approved` : 'New ticket, approved', draftText(approved)));
        const isNew = item.draft && 'title' in item.draft;
        out.push(...written(`${isNew ? 'New ticket' : 'Comment'}, edited by the user and not approved`, message));
        out.push(...written('Notes', answer.notes), ...attachmentLines(answer.attachments));
        if (selected.length && rejected.length) out.push(`- Rejected: ${rejected.join(', ')}`);
        out.push('');
        break;
      }
      case 'concern': {
        out.push(`### ${ws.name}: ${item.title}`, '', `Proposal: ${item.proposal}`, '');
        out.push(
          ...pictures,
          `- Response: ${answer.response ?? UNDECIDED}`,
          ...written('Notes', answer.notes),
          ...attachmentLines(answer.attachments),
          '',
        );
        break;
      }
      case 'decision': {
        out.push(`### ${ws.name}: ${item.decision}`, '', ...(item.reason ? [item.reason, ''] : []), '- Vetoed: yes');
        out.push(...written('Reason', answer.reason), '');
        break;
      }
      default: {
        const _exhaustive: never = kind;
      }
    }
  }
  return out.join('\n');
}

/** What `log` prints for one thing the EA wrote in a conversation. */
export function entryLog(entry: Entry): string {
  if (entry.kind === 'fold') return `## ${entry.workstream} goes on in ${entry.into}, ${entry.at}\n`;
  const label = entry.kind === 'progress' ? 'Progress' : 'Reply';
  return [`## ${label} on ${entry.workstream}, ${entry.at}`, '', ...written('Text', entry.text), ''].join('\n');
}
