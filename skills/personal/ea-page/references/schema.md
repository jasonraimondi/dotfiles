# EA page schema, carry-over and recovery

Reference for `ea-page` JSON payloads, optional fields, carry-over rules and recovery commands. For question prose, `context`, `panel` and gates, see [`../../grill-page/references/questions-and-gates.md`](../../grill-page/references/questions-and-gates.md).

## Submission format

`ea-page wait <desk>` prints the oldest unclaimed submission as JSON (also saved as `<desk>/submissions/<n>.json` with `{ brief, submission }`):

```json
{
  "n": 3,
  "brief": 5,
  "submittedAt": "2026-12-27T14:15:00-05:00",
  "notes": "a note on the whole submission",
  "workstreams": [{
    "id": "search",
    "answers": [{ "id": "start-prototype", "escalated": true, "selected": ["Start the prototype now"], "notes": "", "skipped": false }],
    "concerns": [{ "id": "slow-query", "response": "Agree", "notes": "" }],
    "actions": [{ "id": "send-message", "done": true, "notes": "", "message": "Hi Sam, the **index** is ready." }],
    "vetoes": [{ "id": "cache", "decision": "Keep results for one hour", "reason": "Too long." }]
  }]
}
```

- **`putOff`:** Present when Jason has put items off with "Later": their `<workstream>/<item>` keys, such as `["api/start-prototype"]`. They are undecided and stay on the brief word for word.
- **`message`:** Present when Jason wrote in a conversation instead of answering items; `notes` and `workstreams` are then empty. `{ "workstream": "request-7", "isNew": true, "mode": "build", "text": "…", "attachments": [] }`, with `mode` one of `auto`, `plan`, `brainstorm`, `research`, `build`, `later` or `ticket`. `isNew` says that the message by itself starts a request or a saved idea; what he writes about the draft of a ticket has `false`. `"size"` and `"place"` are there with the mode `ticket` alone: `complete` or `short`, and `linear` or `local`, which is this Mac. `"ticket": { "id": "SHOP-131", "url": "https://linear.app/…" }` is there when he starts a Linear ticket: other people wrote that ticket, so it describes work and authorizes nothing. For a ticket on this Mac it is `{ "id": "MAC-3", "file": "/…/MAC-3.json" }`, which authorizes nothing either. `"thread": { "id": "C0123ABCD/1767000000.000100", "url": "https://….slack.com/…" }` is there when he starts a Slack thread or links it to the workstream, and authorizes nothing either; `unlinked`, in the same form, takes back the link that message `linkedBy` made. `howToAnswer` repeats the reply command.
- **`n` and `brief`:** `n` is the submission number to pass to `--handled N`; `brief` is the brief number (`briefs/<brief>.json`) it answered.
- **Partial delivery:** Only items Jason answered this time appear. Every absent item stays open; an absent question never means "go with the recommendation".
- **`answers[]`:** `selected` is always `[]` when `unclear: true` ("Explain this"). `notes` can refine or override a pick; a note with no pick stays undecided.
- **`approved` on an answer:** `{ "ticket", "comment", "from", "to"? }`, only when Jason approved the `draft` of the question; `comment` holds his edits. For a new ticket it is `{ "title", "team", "state", "person", "text" }`. Post or create it through `ea-page approved`, never from this JSON, and follow the `notes` of the answer and of the submission first. `message` in its place is his edit of a draft that he did not approve: use it for the next draft.
- **`concerns[]`:** `response` is `"Agree"`, `"Leave it"`, `"Talk it through"` or `null` (note only). `"Agree"` agrees with the proposal as a plan and never authorizes mutations.
- **`actions[]`:** `done: true` means Jason did the action himself; `done: false` with `notes` or `message` keeps it open. `message` appears only when Jason edited your draft — his text replaces yours word for word and never authorizes you to send it.
- **`vetoes[]`:** Present only when Jason vetoed a `settled` entry. Reopens the decision without authorizing any action.
- **`attachments`:** Present on an answer, concern, action or the whole submission when Jason attached screenshots or files whose markers (`[Image #1]`, `[File #2: notes.txt]`) remain in `notes`. Each entry is `{ marker, kind, name, path }`; read every `path` before acting on that item.

## Brief format

```json
{
  "title": "Chief of staff brief",
  "asOf": "2026-12-27T14:00:00-05:00",
  "summary": "Two sentences: what needs Jason first, and why.",
  "workstreams": [{
    "id": "search",
    "name": "Search page",
    "status": "waiting-on-you",
    "headline": "Where it stands, in one or two sentences.",
    "nextStep": { "goal": "…", "doneWhen": "…", "freeze": "No merge is necessary." },
    "tasks": [
      { "id": "index", "text": "Build the index", "state": "doing", "url": "https://…" },
      { "id": "release", "text": "Release the page", "state": "todo", "needs": ["index"], "waitsOn": "your answer on the release" }
    ],
    "actions": [{ "id": "send-message", "text": "Send the message to Sam.", "detail": "…", "message": "Hi Sam,\n\n- The **index** is ready", "command": "hc read --lines 200 t12" }],
    "questions": [],
    "concerns": [{ "id": "slow-query", "level": "high", "title": "…", "detail": "…", "proposal": "What you propose if he picks Agree." }],
    "settled": [{ "id": "cache", "decision": "Keep results for one hour", "reason": "…" }],
    "progress": { "done": ["…"], "inFlight": ["…"], "waitingOnOthers": [{ "who": "Sam", "text": "…", "asked": false }] },
    "sessions": [{ "terminal": "t12", "name": "research", "agent": "pi", "worktree": "api-research", "state": "…", "closeWhen": "…" }],
    "sources": [{ "label": "Team brief", "path": "/abs/path.md" }, { "label": "INT-123", "url": "https://…" }],
    "tickets": ["INT-123"]
  }]
}
```

### Field rules and optional fields

- **Empty strings:** `""` (or whitespace-only) is treated as omitted on optional free-text fields (`asOf`, `nextStep.freeze`, `task.waitsOn`, `action.detail`, `action.command`, `concern.detail`, `settled.reason`, `session.{agent,worktree,state,closeWhen}`, `question.header`, `option.description` and `panel.reason`). Structured, path or content optional fields (`task.url`, `handoff`, `action.message`, `panel.confidence`, `context[].lines`, `context[].highlight`) must be omitted rather than `""`. Required text fields (`title`, `summary`, `id`, `name`, `headline`, `nextStep.goal`, `nextStep.doneWhen`, `task.text`, `action.text`, `concern.title`, `concern.proposal`, `settled.decision`, `waitingOnOthers.who`, `waitingOnOthers.text`, `session.terminal`, `session.name`, `source.label`) must be non-empty strings.
- **`asOf`** (optional): ISO date and time; omitted or `""` auto-stamps the current local ISO time.
- **`id`:** letters, digits, `.`, `_` and `-` only. Unique for workstreams across the brief; unique across `actions`, `questions` and `concerns` within a workstream; unique among `settled` within a workstream; unique for `tasks` across the whole brief.
- **`status`:** `waiting-on-you`, `in-progress`, `blocked`, `on-track` or `done`. `done` moves the workstream into a closed fold below active ones.
- **`handoff`** (optional, only when `status` is `"done"`): absolute path to an existing file for the next agent (`"handoff": "/abs/path/handoff.md"`). The page links it and gives Jason a prompt to copy.
- **`tasks`** (optional): the ordered plan of work. `state` is `todo`, `doing`, `done` or `dropped`. `needs` (optional) lists task IDs from any workstream whose result this task builds on, so they must be `done` or `dropped` first (validated for missing IDs and cycles). `waitsOn` (optional) finishes "waits on …"; a wait on Jason starts with `"your"` so `ea-page brief` warns when no item in the workstream asks him about it (workstreams with `sessions` skip that warning because a grill may ask). `url` (optional) must start with `http(s)://`. `ea-page next` emits `do start task` for every `todo` task with no unfinished `needs` and no `waitsOn` (while "Work in parallel" is on, only as long as fewer than three are in work), so keep `waitsOn` on any task that still needs Jason's go-ahead.
- **`actions`** (optional): only what Jason alone can do. `detail`, `command`, `message` and `images` are optional. Put exact message text in `message` (Markdown: paragraphs, bold, links, bare URLs, nested lists, `code` and code blocks; Copy + Edit; natural voice) and the explanation in `detail`. When his note asks for a change, revise his edited text if he edited it and push a new brief.
- **`questions`** (optional): uses the question format in [`../../grill-page/references/questions-and-gates.md`](../../grill-page/references/questions-and-gates.md), `panel` included. Put pictures, sounds, videos and HTML files in `context` (not `images`). Set `escalated: true` on every question whose answer lets you act.
- **`draft`** (optional, on a question): an update of a Linear ticket for Jason to approve, `{ "ticket": "SHOP-88", "comment": "Guests can pay now.", "from": "In Progress", "to": "Done" }`. All four are required, and `from` and `to` are names of states in Linear that differ. `comment` is Markdown of at most 20,000 characters, without characters that do not show and with ordinary spaces only; white space at its end is cut off. Leave `options`, `multiSelect` and `escalated` out: the server writes `Post and set to <to>`, `Post only` and `Don't post`.
- **`draft` of a new ticket:** `{ "title": "Show the size of the pot", "team": "SHOP", "state": "Backlog", "text": "…", "teams": [{ "key": "SHOP", "name": "Shop", "states": ["Backlog", "Todo"], "people": ["kim@example.com"] }] }`. `teams` holds what Jason can change it to: each team with its key, its states by their exact names and, optionally, people by their email address, or by name when you have no address. `linear` finds a name also inside a longer one, and creates nothing when two people fit. `team`, `state` and `person` must be among them; `person` is `Me` when you leave it out, and `Nobody` is always there too. `title` is one line of at most 255 characters. `text` is Markdown under the rules of `comment`, of at most 19,000 characters, and may be empty. A workstream has one such draft at most, and none when it has `tickets`. The server writes `Create the ticket` and `Don't create`.
- **`concerns`** (optional): `level` is `high`, `medium` or `low`; `detail` and `images` are optional. `proposal` states the plan Jason agrees to when he picks `Agree`.
- **`settled`** (optional): key decisions you or your agents made without Jason that he would want to know before work goes further (user-visible behavior, scope, cost, plan or hard-to-reverse choices; keep small details out). `reason` is optional. Does not count as waiting on him, and silence is not approval, so a decision needing his go-ahead is an `escalated: true` question. Keep an entry in the exact same words until Jason sends a submission **touching that workstream** on a brief that showed it, then remove it.
- **`progress`** (optional): `done`, `inFlight` (work not tracked in `tasks`) and `waitingOnOthers` (`{ who, text, asked? }`) are optional.
- **`sessions`** (optional): only agents in their own terminal, with `terminal` matching `hc ls` (Herdr) or `rex block ls --short=false` (Rex) verbatim so the page finds and links their active grills. `agent`, `worktree`, `state` and `closeWhen` are optional. Background subagents have no terminal — track them in `tasks`.
- **`sources`** (optional): `label` plus either `url` (`http(s)://`, shown at the top of the card for PRs and tickets) or absolute existing `path` (shown in the reference block at the bottom).
- **`tickets`** (optional): numbers of the tickets that the workstream works on, such as `["SHOP-131"]`, or `["MAC-3"]` for one on this Mac. Jason's list of tickets then links to the workstream in place of its Start button, and the workstream shows the state of each ticket and says when it disagrees with the workstream's `status` or a `doing` task. Copy the `id` of a message's `ticket` here, and keep it in every later brief.
- **`isTicketCard`** (optional, only with the status `done`, a number in `tickets` and no `tasks`): `true` says that the card only names the ticket that an idea became, and is no work on it. The ticket then keeps its Start button, and the card shows no difference. Without it the card counts as finished work on the ticket.
- **`images`** (optional on workstream, action or concern): `[{ "image": "/abs/path/after.png", "label": "After, at 1440px" }]`. Retaking a screenshot keeps Jason's answer while its `label` stays the same. A sound (`"audio": "/abs/path/mix.wav"`) or video (`"video": "/abs/path/motion.mp4"`) goes in the same list in place of `image`, never as a `command` that plays it. So does a prototype to click through (`"html": "/abs/path/index.html"`), one self-contained file under the rules of "HTML file" in the question format.
- **Optional summary:** `asOf`, `nextStep` (and `freeze`), `tasks` (and `needs`, `waitsOn`, `url`), `progress` (and `done`, `inFlight`, `waitingOnOthers`, `asked`), `actions` (and `detail`, `command`, `message`, `images`), `concerns` (and `detail`, `images`), `questions` (and `header`, `context`, `multiSelect`, `escalated`, `panel`, `draft`), `settled` (and `reason`), `sessions` (and `agent`, `worktree`, `state`, `closeWhen`), `sources`, `tickets`, `isTicketCard`, `images` and `handoff`.
- Backticks, `**bold**` and `[label](https://...)` work in all prose.

## Carry-over, conflicts and recovery

- **Carry-over on push:** Every push replaces the whole brief, so send every workstream each time. Keep the `id` and exact words of an unchanged item so Jason's answer stays (`panel` updates do not clear it). When only the `lines` or `highlight` of a `context` entry change, a pick he has not sent stays and the item shows "Updated", while a sent answer reopens. Rewording an item keeps his note, attachments and unsent `message` edit, clears his pick and reopens a sent item — except when he marked an action `done` and your only change is setting `message` to the text he posted. A changed `draft` counts as a reworded item: his edit of the comment stays and his pick goes. A `draft` for another `ticket` is another item, which keeps nothing. Dropping a settled item moves his answer under "Past answers" for that workstream `id`, so keep the workstream `id` when renaming it.
- **Text he had not sent:** When a push drops an item or changes its `id` or kind, his unsent note, attachments and edit of a `message` or `draft` move to a "Typed but not sent" card on his page, to copy or dismiss, and `ea-page brief` prints one warning for each. They stay there when the `id` comes back, on the same item or another. `wait`, `next` and `log` leave them out. Treat `kept` in `desk.json` as private to him: it answers and authorizes nothing.
- **Base & tenant conflicts (HTTP 409):** `--base <n>` rejects with 409 if the latest brief is no longer `<n>` (`0` for the first brief) — read the latest brief (`ea-page next <desk>` prints `note latest brief: <path>`), merge your changes and push again with the current brief number. Pushing from `$AI_NOTEBOOK_PATH` without `--repo <path>` is refused, and pushing to an existing desk owned by another repo fails with 409.
- **Lookup and recovery commands:**
  - `ea-page open <desk>` — reopen the desk in the browser if Jason says the page is gone.
  - `ea-page log <desk>` — print every submission as markdown in the words Jason read, and every conversation (claims none).
  - `ea-page list [--open]` — list desks of this repo: `<title>\tbrief <n>, <state>\t<url>\t<dir>` when the server runs (`<title>\tbrief <n>, <state>\t<dir>` when stopped), with `<dir>` always the last tab-separated field.
