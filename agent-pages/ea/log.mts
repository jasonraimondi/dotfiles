import { type Brief, itemsOf } from './brief.mts';
import type { Submission } from './server.mts';

export type Answered = { n: number; submission: Submission; briefNumber: number; brief: Brief };

const UNDECIDED = 'none, still undecided';

/** What `log` prints for one submission: each item he answered, in the words of the brief he read. */
export function submissionLog({ n, submission, briefNumber, brief }: Answered): string {
  const out = [`## Submission ${n}, ${submission.submittedAt}, on brief ${briefNumber}`, ''];
  if (submission.notes.trim()) out.push(submission.notes.trim(), '');
  for (const sent of submission.workstreams) {
    const ws = brief.workstreams.find((w) => w.id === sent.id)!;
    for (const { kind, item } of itemsOf(ws)) {
      const notes = (text: string) => text.trim() ? [`- Notes: ${text.trim()}`] : [];
      switch (kind) {
        case 'action': {
          const answer = sent.actions.find((a) => a.id === item.id);
          if (!answer) break;
          out.push(`### ${ws.name}: ${item.text}`, '', `- Done: ${answer.done ? 'yes' : 'no'}`, ...notes(answer.notes));
          if (answer.message !== undefined) {
            out.push('- Message, edited by the user:', '', ...answer.message.split('\n').map((line) => `  > ${line}`.trimEnd()));
          }
          out.push('');
          break;
        }
        case 'question': {
          const answer = sent.answers.find((a) => a.id === item.id);
          if (!answer) break;
          const { selected } = answer;
          const rejected = item.options
            .filter((o) => !selected.includes(o.label))
            .map((o) => (o.recommended ? `${o.label} (recommended)` : o.label));
          out.push(`### ${ws.name}: ${item.header || item.id}`, '', item.question, '');
          out.push(`- Choice: ${selected.join(', ') || UNDECIDED}`, ...notes(answer.notes));
          if (selected.length && rejected.length) out.push(`- Rejected: ${rejected.join(', ')}`);
          out.push('');
          break;
        }
        case 'concern': {
          const answer = sent.concerns.find((c) => c.id === item.id);
          if (!answer) break;
          out.push(`### ${ws.name}: ${item.title}`, '', `Proposal: ${item.proposal}`, '');
          out.push(`- Response: ${answer.response ?? UNDECIDED}`, ...notes(answer.notes), '');
          break;
        }
        default: {
          const _exhaustive: never = kind;
        }
      }
    }
  }
  return out.join('\n');
}
