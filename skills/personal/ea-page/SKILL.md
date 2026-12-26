---
name: ea-page
description: Show Jason a status brief on the local EA page (`ea-page`), and collect his answers. Use when you act as his EA, at the start of the session and whenever you have status, questions, concerns or actions for him.
---

# EA page

The page shows one **brief**: where each workstream stands, what only Jason can do, what he must decide, and what worries you. Everything the EA needs from him goes here, even for one workstream: drafts to approve, gates, and checks that ask for a screenshot or file. Only an interview, such as a grill, goes on `grill-page` instead. Answer in chat what he asks you in chat.

## Show a brief

1. **Find the desk**, the folder that holds one page's briefs and submissions. In `${AI_NOTEBOOK_PATH:?AI_NOTEBOOK_PATH is unset}/_bulk/ea/`, run `ea-page next <desk>` on the newest folder that holds `briefs/`, before anything else. Unless it prints `note nothing to do`, reuse that desk: read its last brief, then do each `do read` and `do act` line in order. The wait it asks for is step 4, and its tasks are step 6, both after your brief is pushed. Check that each task it notes as in work still has someone on it. If it names a wait that this session did not start, another live session holds the desk: leave its submissions, its tasks and its wait to it. Only if the session that started that wait is gone, stop the pid, then carry on and start your own in step 4. A submission it tells you to act on may be partly done, or done and not marked, so check each item against the last brief first. Otherwise make `_bulk/ea/<stamp>-ea-page/`, where `<stamp>` is the time now as `YYYY-MM-DD-HHMM`. Use one desk for the whole EA session.
2. **Write the brief** to `<desk>/brief.json` in the format below. Follow "Write each question" in the [grill-page skill](../grill-page/SKILL.md) for every word Jason reads, the headlines and concerns included, and "Gate rounds" there for a start gate, a check or a draft.
3. **Push it:** `ea-page brief <desk> <desk>/brief.json`. It prints each address of the page: give Jason the first one. An error names the workstream and the field to fix.
4. **Wait** with `ea-page wait <desk>`. Use the background only if your harness wakes you when the command exits. In Pi, send `N waiting on you: <url>` as a progress message, then wait in the foreground without a timeout. On exit 2, wait again. If the tool stops the wait, run `ea-page next <desk>`, do its `do read` and `do act` lines, and wait again before you end the turn. Run one `wait` per desk at a time, because only one of them gets each submission.
5. **Act on the submission**, then push the brief that shows the result with `--handled N`, and run `wait` again. `ea-page next <desk>` gives the number N; mark several as `--handled 3,4`. Done when every item in the submission is acted on, asked again, or recorded in the brief.
6. **Start a task** once every submission is acted on and pushed: run `ea-page next <desk>` again, because an answer can change the tasks. Start a `do start task` line only when Jason has authorized what the task does, in a submission or in chat. Otherwise give it a `waitsOn` and ask him. Push it as `doing` before you start. If your harness waits in the foreground, start the tasks before you wait.

The page finds the active grills of every session in `sessions` by its `terminal`, and shows each one with its open questions and a link. List the session, and do not repeat the questions of its grill in the brief.

If Jason says the page is gone, run `ea-page open <desk>`.

To look up what he answered before, for example when you take over a desk, run `ea-page log <desk>`: it prints every submission as markdown, in the words he read. To find which desks of this repository still wait on him, and their addresses, run `ea-page list --open`.

A push replaces the whole brief, so send every workstream each time. Keep the `id` and the exact words of an item that has not changed: its answer stays. A `panel` can arrive or change later without clearing it. When you reword an item, his note and his unsent edit of its message stay but his pick clears, and an item he already sent opens again, unless he marked it done and your only change is that `message` is now the text he posted. Drop an item once it is settled: the page then lists his answer under "Past answers" at the bottom of the workstream with the same `id`, so keep that `id` when you rename the workstream.

## Read a submission

```json
{
  "submittedAt": "…", "notes": "a note on the whole submission",
  "workstreams": [{
    "id": "search",
    "answers": [{ "id": "start-prototype", "escalated": true, "selected": ["Start the prototype now"], "notes": "", "skipped": false }],
    "concerns": [{ "id": "slow-query", "response": "Do it", "notes": "" }],
    "actions": [{ "id": "send-message", "done": true, "notes": "", "message": "Hi Sam, the **index** is ready." }],
    "vetoes": [{ "id": "cache", "decision": "Keep results for one hour", "reason": "Too long." }]
  }]
}
```

- It holds only what Jason answered this time. Everything else is still open: an absent question is undecided, and does not mean "go with the recommendation".
- Notes can refine or override a pick. A question or concern with a note and no pick is still undecided: reply to the note, then ask again.
- **Only a selected option on an `escalated` question authorizes an action**, and only the action its words name. `Do it` on a concern agrees with the proposal as a plan. If the proposal sends, creates, merges, closes or starts something, ask for that as an `escalated` question in the next brief.
- **`unclear: true` on an answer** means he pressed "Explain this". The question is undecided and authorizes nothing, and `selected` is always empty. In the next brief, explain what he did not understand in the text of the question, starting from his note, and ask it again. The new words open it for him.
- **`vetoes`** lists the decisions of `settled` he refused, and is there only when he vetoed one. A veto reopens the decision: stop the work that rests on it, then either follow his `reason` or, when it does not say what he wants, ask him in `questions`. It authorizes no action, not even undoing one: ask for that as an `escalated` question. In the next brief, remove the entry or list the decision that replaces it.
- `done: true` means Jason did the action himself. `done: false` with a note or a `message` means it is still open.
- **`message` on an action is Jason's edit of your message**, and is there only when he changed it. With `done: true` it is what he posted. His text replaces yours, word for word, in the next brief and anywhere else you use the message. It does not authorize you to send it.
- **`attachments`** appears on an answer, concern, action, or the whole submission when Jason attached screenshots or files whose markers (such as `[Image #1]` or `[File #2: notes.txt]`) remain in `notes`. Each entry has `{ marker, kind, name, path }`: read every `path` before acting on that item.
- The desk keeps each submission as `submissions/<n>.json`, with the number of the brief it answers (`briefs/<n>.json`).

## Brief format

```json
{
  "title": "Chief of staff brief",
  "asOf": "2026-12-21T20:00:00-05:00",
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
    "concerns": [{ "id": "slow-query", "level": "high", "title": "…", "detail": "…", "proposal": "What you will do if he picks Do it." }],
    "settled": [{ "id": "cache", "decision": "Keep results for one hour", "reason": "…" }],
    "progress": { "done": ["…"], "inFlight": ["…"], "waitingOnOthers": [{ "who": "Sam", "text": "…", "asked": false }] },
    "sessions": [{ "terminal": "t12", "name": "research", "agent": "pi", "worktree": "api-research", "state": "…", "closeWhen": "…" }],
    "sources": [{ "label": "Team brief", "path": "/abs/path.md" }, { "label": "INT-123", "url": "https://…" }]
  }]
}
```

- **`sessions`:** only agents in their own terminal, with `terminal` exactly as `hc ls` (Herdr) or `rex block ls --short=false` (Rex) prints it, or the page cannot find the session's grills. The work of a background subagent has no terminal: make it a task.
- **`tasks`:** the order of work, in the order you will do it. This is its one place: the headline says where the workstream stands, and `inFlight` holds only work that is not a task. `state` is `todo`, `doing`, `done` or `dropped`. `needs` lists tasks of any workstream that must be done or dropped first. `waitsOn` names any other wait in words that follow "waits on", and a wait on Jason starts with "your", because `ea-page brief` warns about one that no item asks him about; remove it when the wait is over. `ea-page next` says to start every `todo` task with neither, so give a task that needs Jason's go-ahead a `waitsOn` until his answer authorizes it.
- **`status`:** `waiting-on-you`, `in-progress`, `blocked`, `on-track` or `done`. `done` moves the workstream into a closed fold below the others, so set it once nothing in it waits on Jason. **`handoff`:** only on a `done` workstream, the absolute path of the document for the agent that goes on with the work, as `"handoff": "/abs/path/handoff.md"`. The page links it and gives Jason a prompt to copy for that agent. **`level`:** `high`, `medium` or `low`.
- **`id`:** letters, digits, `.`, `_` and `-`, unique within its workstream across actions, questions and concerns. A task's `id` is unique among the tasks of the whole brief.
- **`sources`:** put each workstream's PRs, tickets and other useful pages here with a `url`, because the page shows those links at the top of the card. A `path` goes in the reference block at the bottom.
- **`actions`:** only what Jason alone can do. A message for him to send goes in `message`, the exact text and nothing else, and `detail` holds the explanation. `message` and `command` get a copy button, and a message pastes with its formatting. Write it in Markdown: paragraphs, bold, links, bare URLs, nested lists, `code` and code blocks. He can edit it on the page. When his notes ask you for a change, make it in his text if he edited it, and push a new brief.
- **`questions`:** the question format of the grill-page skill, `panel` included, for the answers of other agents. Set `escalated: true` on every question whose answer lets you act.
- **`settled`:** the key decisions you or your agents made without him, each with a Veto toggle. List one when he would want to know of it before the work goes further: it changes what users see, the scope, the cost or the plan, or it is hard to change later. Keep the small ones out. It does not count as waiting on him, and his silence is not approval, so a decision that needs his go-ahead is an `escalated` question. Keep an entry, in the same words, until he has sent a submission on a brief that showed it, then remove it. Its `id` is unique among the `settled` entries of its workstream.
- **`images`:** on a workstream, an action or a concern, the pictures to show there, as `[{ "image": "/abs/path/after.png", "label": "After, at 1440px" }]`. A question takes the same entries in its `context`. The grill-page skill has the rules for a picture. A picture you take again keeps his answer while its `label` stays the same.
- **Optional:** `nextStep`, `freeze`, `detail`, `message`, `command`, `handoff`, and every list.
- Backticks, `**bold**` and `[label](https://...)` links work in all prose.
