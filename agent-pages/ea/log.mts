import { pictureLines } from '../pictures.mts';
import { type Brief, decisionsOf, figuresOf, itemsOf } from './brief.mts';
import type { Submission } from './server.mts';

export type Answered = { n: number; submission: Submission; briefNumber: number; brief: Brief };

const UNDECIDED = 'none, still undecided';

/** A bullet with what the user wrote. Several lines go in a quote inside it, or a heading in them would end the bullet. */
function written(label: string, text = ''): string[] {
  const lines = text.trim().split('\n');
  if (lines.length > 1) return [`- ${label}:`, '', ...lines.map((line) => `  > ${line}`.trimEnd())];
  return lines[0] ? [`- ${label}: ${lines[0]}`] : [];
}

/** What `log` prints for one submission: each item he answered and decision he vetoed, in the words of the brief he read. */
export function submissionLog({ n, submission, briefNumber, brief }: Answered): string {
  const out = [`## Submission ${n}, ${submission.submittedAt}, on brief ${briefNumber}`, ''];
  if (submission.notes.trim()) out.push(...written('Note', submission.notes), '');
  for (const sent of submission.workstreams) {
    const ws = brief.workstreams.find((w) => w.id === sent.id)!;
    for (const { kind, item } of itemsOf(ws)) {
      const pictures = pictureLines(figuresOf(item));
      switch (kind) {
        case 'action': {
          const answer = sent.actions.find((a) => a.id === item.id);
          if (!answer) break;
          out.push(`### ${ws.name}: ${item.text}`, '', ...pictures, `- Done: ${answer.done ? 'yes' : 'no'}`);
          out.push(...written('Notes', answer.notes), ...written('Message, edited by the user', answer.message), '');
          break;
        }
        case 'question': {
          const answer = sent.answers.find((a) => a.id === item.id);
          if (!answer) break;
          const { selected, unclear } = answer;
          const rejected = item.options
            .filter((o) => !selected.includes(o.label))
            .map((o) => (o.recommended ? `${o.label} (recommended)` : o.label));
          out.push(`### ${ws.name}: ${item.header || item.id}`, '', item.question, '');
          const choice = unclear ? 'unclear, so ask again' : selected.join(', ') || UNDECIDED;
          out.push(...pictures, `- Choice: ${choice}`, ...written('Notes', answer.notes));
          if (!unclear && selected.length && rejected.length) out.push(`- Rejected: ${rejected.join(', ')}`);
          out.push('');
          break;
        }
        case 'concern': {
          const answer = sent.concerns.find((c) => c.id === item.id);
          if (!answer) break;
          out.push(`### ${ws.name}: ${item.title}`, '', `Proposal: ${item.proposal}`, '');
          out.push(...pictures, `- Response: ${answer.response ?? UNDECIDED}`, ...written('Notes', answer.notes), '');
          break;
        }
        default: {
          const _exhaustive: never = kind;
        }
      }
    }
    for (const { item } of decisionsOf(ws)) {
      const veto = sent.vetoes?.find((v) => v.id === item.id);
      if (!veto) continue;
      out.push(`### ${ws.name}: ${item.decision}`, '', ...(item.reason ? [item.reason, ''] : []), '- Vetoed: yes');
      out.push(...written('Reason', veto.reason), '');
    }
  }
  return out.join('\n');
}
