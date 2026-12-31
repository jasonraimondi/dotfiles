// The draft of a new ticket as one text, so that whatever compares, keeps or approves an edit has all of the ticket.
// It uses no browser API, so Node can test it.

export const ME = 'Me';
export const NOBODY = 'Nobody';

const WRITTEN = /^Title: ([^\n\t]*)\nTeam: ([^\n]*)\nState: ([^\n]*)\nAssigned to: ([^\n]*)(?:\n\n([^]*))?$/;

/** @param {{ title: string; team: string; state: string; person: string; text: string }} ticket */
export const writeTicket = ({ title, team, state, person, text }) =>
  `Title: ${title}\nTeam: ${team}\nState: ${state}\nAssigned to: ${person}\n\n${text}`;

/** Reads what `writeTicket` wrote, also without the space at its end. Gives nothing for any other text. */
export function readTicket(written) {
  const [, title, team, state, person, text = ''] = WRITTEN.exec(written) ?? [];
  return title === undefined ? undefined : { title, team, state, person, text };
}

/**
 * The ticket as Linear stores it, without the space around its title and at the end of its text.
 * @param {{ title: string; team: string; state: string; person: string; text: string }} ticket
 */
export const finalTicket = ({ title, team, state, person, text }) => ({ title: title.trim(), team, state, person, text: text.trimEnd() });

/** The people that a new ticket of a team can go to. */
export const peopleOf = (team) => [ME, NOBODY, ...team?.people ?? []];

/** Whether a draft offers this team, with this state and person. */
export function offers({ teams }, { team, state, person }) {
  const own = teams.find(({ key }) => key === team);
  return Boolean(own?.states.includes(state)) && peopleOf(own).includes(person);
}
