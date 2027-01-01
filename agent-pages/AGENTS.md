**This copy is frozen. The live agent pages, with their tests, skills and hook, are in `~/Code/jason/agent-pages` (https://github.com/jasonraimondi/agent-pages); make every change there.**

# Agent Pages

How the local pages of `ea-page` and `grill-page` work, and the rules that a change to them has to keep. The rest of the repository is covered by `../AGENTS.md`.

## Commands

Run these from the root of the checkout, after `npm ci`: the pages and their tests need its packages.

```bash
bash -O extglob -c 'node --test --test-concurrency=16 tests/!(agent-pages-browser*|agent-pages-webkit*).test.mts'  # Every suite but the browser ones, in parallel
node --test --test-concurrency=1 tests/agent-pages-browser-*.test.mts  # All pages in a Chrome without a window, one file at a time; skipped where there is none. GitHub does not run them, so run them before a merge
npx playwright install webkit     # Install the WebKit that the next command drives; repeat after a Playwright update
node --test tests/agent-pages-webkit.test.mts  # The engine of Safari on a phone size; skipped where there is no WebKit
bash agent-pages/install.sh       # Install what the commands of this checkout need to run; it removes development packages when it installs
bash tests/agent-pages-attention-hook.test.sh  # Feed the Claude Code hook fake requests, with a stub for curl
npm run typecheck                # Type check the pages and their tests
npm run vendor                   # Copy the installed Preact and htm into agent-pages/vendor/
```

Each suite is named for what it covers, so run the one for your area alone while you work.

## Pages and the server

`agent-pages/` serves the local pages where agents put things in front of the user. The files at its root are shared: the server, HTTP and storage helpers, file excerpts and CLI plumbing. Each page is a subfolder (`grill/`, `ea/`, `slack/`, `later/`) with its own `server.mts` routes and `page.html`, and a `cli.mts` when agents push to it.

To add a page, export a `Page` from a new subfolder, list it in `agent-pages/serve.mts` before the grill page, and add its launcher to `bin/`. The page then appears in the switcher that every page loads from `pages.js`, and its `related()` puts links to it on the other pages, matched by the terminal of the agent session. A page that a tenant must never open on, although it stands before the grill page, sets `opensNoTenant`. One that holds things that wait on nobody counts them in `aside()`: its tab comes last and shows a plain number.

The server sends every link: a page follows the `links` of a response, and an action that is not allowed now has no link.

### Packages

A push from newer code stops the running server before it starts its own, so a package that is missing at that moment would leave the user without a server. `installed.mts` compares the `dependencies` of the lockfile with `node_modules`. `run-cli.sh` loads it through `guard.mts` before each command, and `ensureServer` asks again just before it stops a server. Then it also runs `serve.mts --check`, which loads the code of the new server and exits, and a failure leaves the old server running.

- `installed.mts` and `guard.mts` import only Node built-ins and each other, because they run while packages can be missing.
- `serve.mts --check` ends before the first statement that acts, so a module of the server does nothing outside its own process while it is imported.
- `version()` hashes the locked runtime packages, so a push after an update of one replaces the server. A copy of `agent-pages/` in a test needs `package-lock.json` and `node_modules` beside it, which `installIn` of `tests/page-harness.mts` links.
- On a checkout whose server or commands are in use, install with `agent-pages/install.sh`: `npm ci` by hand empties `node_modules` before it asks the registry. The script runs it in `node_modules.new/` and swaps the folders when it is complete, so the development packages of that checkout are gone until the next `npm ci`. A second install waits for the first.

### What an agent sends

`schema.mts` holds the `zod` schema of each kind of field, and `parse`, which puts all wrong fields in one error. `question.mts`, `excerpt.mts`, `pictures.mts`, `media.mts` and `ea/brief.mts` build what an agent sends from them. Give every schema its own message, because an agent reads it after the path of the field: the messages of `zod` do not say what to send. A check between fields goes in `checked`, because `refine` on an object does not run while one of its fields is wrong. An object keeps the fields in the order of its shape, and the pages compare the JSON of an item with the stored one, so another order in a shape would drop the answers of the user. In a round, mistakes in `questions` hide those in `settled`, which `grill/server.mts` still reads by hand and which stops at its first. After a push the command compares what was sent with what the schemas made of it, and warns about each field that is gone or has another type, so a schema that renames a field or changes its type gives a false warning. Only the server and the commands import `zod`; a script of a page imports no package.

### Sounds and videos

They go the way of a picture: the same fields, the folder `pictures/` and the route `api/picture`. `media.mts` takes only what both Safari and Chrome play, and Safari plays a video only from a server that answers ranges (`sendMediaIn`).

A push can give an item new elements while the user listens. `Player` in `ui.js` moves the old player into them within the same drawing, because a browser stops one only when it is still off the page afterwards. So give a player no other way onto the page. It finds the old player by item and address, because two items can show the same file. A player that a fold hides pauses and keeps its place (`pauseHidden`). A tab that plays does not reload by itself.

### HTML files

An HTML file is checked and copied like a picture (`html` in `pictures.mts`), but its scripts run, on the origin of the pages. So it opens at an address of its own (`shown.mts`), and these rules hold there:

- The policy is on the response, because the file opens as a tab: a `sandbox` without `allow-same-origin`. Only `sendHtmlIn` sends one to run, and every other route sends it as a download.
- A script can read its own address, the referrer and its opener. So the address holds no token, and the link has `noopener noreferrer`. Without `noreferrer` the pages would tell it their address, because their policy is `same-origin`.
- The boundary is the token and the origin, not the network. The policy stops what the file would load and its requests (`default-src 'none'`, `form-action 'none'`), but no policy stops WebRTC, a preconnect in WebKit or a file that leads its own tab elsewhere, a device in the network of the user included. So a file can send out what it knows: its own content and address, and what the user types into it.
- In WebKit a script that never rests also blocks the page that opened the file.

### Scripts

A page script draws with Preact and `htm`, with no build step: its import map names the copies in `agent-pages/vendor/` by relative URL, and `ui.js` holds what the pages share. The script keeps its data in module variables and redraws from the root with `draw()`; a keyed list is what keeps a field the user is typing in across a push.

The server serves only the scripts in `SHARED_SCRIPTS` of `server.mts`, so a new shared file goes there, and so does the script of one page (`ea/conversation.js`, `ea/tickets.js`, `slack/start.js`). `docs/adr/0001-agent-pages-preact-without-a-build.md` says why.

### Tenants, the token and `/`

All pages share one server, one token and `~/.cache/grill-page/`. Each session and desk belongs to a tenant, the main checkout of the repository its agent ran in (`tenant.mts`), and keeps the tenant of its first push. The server strips `t/<tenant>/` after the token before it routes, so a page's relative URLs keep its tenant. A page lists only what `Request.tenant` owns, and builds each link to an item from `Site.root` and that item's own tenant. What an older version saved without a tenant has the key `no-tenant`.

No page shows several tenants together but `/` and the tab "Later". An address without a tenant is for the commands of an agent, the stream and the shared files. Asked for a page, it sets the cookie and answers with a page that leads to `/`, because old links and bookmarks lead there. It is no redirect, which would lose the `SameSite=Strict` cookie after a click on another website.

The server listens on every network, so a route that takes a file path to read goes in the page's `localOnly`.

Two paths are outside the token, both for `GET` only. `/shown/<key>/<id>/<name>` opens one HTML file of a desk or session and nothing else. The key is an HMAC of the other two parts, made with the token, so nobody can guess it or make one for another file, and only the view of the brief or grill that shows the file names it. It sets and reads no cookie.

The other is `/`: `start.mts` lists there what each page's `openItems()` returns, only for a browser whose cookie shows that it opened a page with the token before, and answers any other request like an unknown path. That cookie must open nothing else, so every other route keeps needing the token. The first link of the bar on each page leads there.

## Browser tests

A change to focus, the caret, scrolling, or what a page does when a request fails, hangs or loses its reply gets a case in the `tests/agent-pages-browser-<area>.test.mts` file that covers it, in place of a harness of its own; `tests/page-harness.mts` has real keys and clicks, several devices, those network faults, and the helpers that more than one of these files uses. Give each case its own `startPages`, and wait for a state with `until` or `fault().hit()`.

## Reloads and settings

The server tells open tabs of changed page files with the next keepalive or stream, but not while its own code differs from the checkout: such files can need the server that replaces it. A tab then reloads by itself, or shows "Update available" and leaves the reload to the user if the caret is in a text field or a file picker is open at that moment, or `isDirty` says that a reload would lose something.

`settings.html` is no `Page`: the server sends it at `settings`, the gear in the header that `pages.js` draws leads to it, and it has no tab. `settings.mjs` reads and writes what it sets, which each browser keeps in `localStorage`. The page has one group for each reach: this repository, all repositories, this browser. Only the heading of a group says how far its settings reach, so a new setting goes into the group that is true for it and does not repeat that. Three choices count on every device, so the server keeps them: Tickets and Slack, each for one tenant (`linear.json` and `slack.json`), and whether the server also ends the old session of an EA that the user started, for all desks (`~/.cache/grill-page/close-old.json`). It leaves such a session alone unless the log surely has nothing from the user since the handover: `isOfUser` in `ea/memory.mts` counts every entry as his that Claude Code does not mark as its own.

## Notifications

Each open Briefs, Grills, Slack or Later page tells the user of the news of every tenant. The settings and `/` have no stream, so they tell of nothing. A route that has news calls `Tabs.notify()`, whose `Notice` reaches each tab through the stream, and `connectEvents` passes it to `notifyOnce` of `ui.js`. That shows it in one tab of the browser, whichever takes the lock for its `id` first, and in none when a tab says that the user sees it there. So the other tabs wait a second. The only tab does not, because its news would be lost if it left its page meanwhile. Blocked agents come the same way from `attention.js`. The page of a brief also finds new items and replies by itself when it loads the brief, because a notice that is sent while it has no connection is lost: it makes the same `id` as the server, so change both together. A later brief can replace the one that brought the news before the page loads it, so the view names that one as `newsIn`.

## Blocked and working agents

`attention.mts` keeps the list of blocked agents and counts the working ones of each tenant, which with the tasks in progress of its newest brief (`Page.doing`) decide the ring of its circle. A change of work reloads every open page, so it is told only for a tenant that a page lists, and at most every 3 seconds.

It runs one `hc events --json` while a tab is open and for 20 seconds after the last one or after a look at `/`, which waits at most a second for the first list, and `claude/hooks/agent-pages-attention.sh` adds the command that a Claude Code session asks about through `api/attention`, which takes a POST from this machine only.

The same list says which terminals are live. The server adds an `address` to a session only while its terminal is one of them, so an `address` means that the session ran when Herdr last answered, and a phone offers to copy it. The start or end of a terminal goes through `tellLive()` of each page, only to the tabs that show the session and at most every 3 seconds, because each telling loads the brief or grill again.

`attention.js` draws the banner on each page, for the agents that `api/attention` marks with `isHere`, and notifies of all of them. A command can hold a secret, so its text stays behind the token: `/` shows only counts, one for each tenant that it lists and one for all other agents, and a notification leaves it out. A block comes without a folder, which `hc get` tells a moment later. The banner and the counts do not wait for it, but the notification does while the alert has `isLocating`: until `hc` answers or fails, and at most 3 seconds. The server ends that wait, so any tab that is open then notifies, also one that opened meanwhile. A request to focus a pane names only the id of an alert.

## Conversations

A message can carry a value that an open page of an older version does not know, and `conversation.js` cannot draw a mode without a label. So `conversationsOf` sends a new mode as a field of its own, as it does with `isPlan`.

## Starting and ending an EA (`ea/launch.mts`)

`ea/launch.mts` starts an EA in Herdr when a message or submitted answers find none open on their desk (an idea saved for later starts none), and ends one that it started after 24 quiet hours. Each terminal from which an agent waits or writes on a desk is a file in `~/.cache/grill-page/panes/<desk id>/`, and an agent in any of them counts as an open EA for a day after its last act there, or for as long as it works or asks.

Three rules hold there:

- Nothing starts while the state is unknown, so an unclear answer of `hc` counts as "maybe open".
- The arguments of `hc run` hold only values that the server made, never text of the user.
- Trust in `~/.claude.json` is read and never written.

Herdr's unique name `ea-<desk id>` is what keeps a second server from starting a second EA. `EA_QUIET_SECONDS` shortens the day for a trial. A tenant without a desk has the page `ea/new-<tenant key>/`, whose first message makes the desk.

## Memory of an EA (`ea/memory.mts`)

`ea/memory.mts` reads how full the memory of a desk's EA is. `ea-page wait` writes the process and the terminal of the agent that waits to `~/.cache/grill-page/eas/<desk id>.json`, Claude Code names the session of that process in `~/.claude/sessions/`, and the log of that session holds the sizes. The log is private text, so only numbers, a yes or a no leave that file, and a session that cannot be found gives no number instead of an old one.

The page also shows none while the terminal that waited last is not the one whose state it tells and the last one that worked on the desk, because a new EA can start before the one before it ends.

## Handover (`ea/handover.mts`)

`ea/handover.mts` hands the desk of an EA with 250,000 tokens or more in its memory to a fresh one (`EA_HANDOVER_TOKENS` sets another limit for a trial). `Launcher.tendHandovers()` moves it on every 30 seconds, from the files in the desk alone.

Three rules hold there:

- Handover `h` ends in one file, `handover.<h>.outcome`, which `settle()` puts in place with a link that fails when the file exists: from `taken` on the desk is that of the fresh EA, and before that it is that of the old one.
- While an offer has no outcome, nobody acts on the desk, so a new command or route that lets an agent write there asks `refusalFor()` first.
- An unknown memory, process, terminal or answer of `hc` starts nothing and ends nothing, and while a file of a handover cannot be read, nobody has the desk.

Only the deadline gives the desk back while Herdr is silent. That is safe because the fresh EA is known by what it carries, never by what the server learned of its terminal: `EA_HANDOVER` names the desk, `h` and its process, which nothing that it starts can match, and once `h` is called off, whoever carries it is out for good.

The label `ea.handover` of a terminal tells the EA after handover `h` from the one before it.

## Work in parallel (`ea/parallel.mts`)

The switch at the top of a brief is `parallel.json` in the desk, which only a page sets. `parallel.told.json` holds what a `wait` told the EA of the desk, so `ea-page wait` prints only a change that lasts, and an EA that starts later learns the choice from `ea-page next`. When `next` says that it is on, it leaves `parallel.said.json`, so that the EA also hears when it goes off. An EA that is asked to hand over hears nothing of it, because it may start nothing more, and the fresh one does.

Off is the same as never pressed: the EA chooses how many tasks run side by side, and `next` lists every ready one. On, `next` fills up to three places. A task in work that has `waitsOn` has no helper and takes no place. The server cannot see what a task needs an approval for, so each text for the EA says that the switch approves no task. It approves only a worktree for each task that is approved already.

## Later (`ea/later.mts`)

`later.json` in the desk holds the items that the user put off, which only a page sets, each with its words and the time. A mark counts while the item asks the same (`asksSame`): it rests while the item is off the brief, and a push with other words deletes it, so that the old words cannot hide an item later. A put-off item waits on nobody, so each count of what waits has to leave it out: `waitingIn` on the server, `waiting` in `answer.mjs` on the page, and `undecidedIn` for `ea-page next`, which counts differently on purpose. The status that the agent wrote can still say "waiting on you", and `statusShown` corrects it.

It approves nothing. The server puts off only an item without an answer, so an approval that was sent stays in force until the user clears it, and the page saves what he cleared first. Submit deletes the mark of what it sends, except of an action with only a note, and does so before it stores the submission, because a `wait` in another process can claim that at once. The EA hears of it from `next` and beside a submission, and no `wait` ends for it, because it changes nothing that the EA has to do now.

On the page an item changes its place only in `putOff()` or while the user is not in it (`isAside`), so that another device takes no text field from under his caret. An answer that he gives while the press is on its way is his newer word: `putOff()` then takes the mark back, and no view moves a pick that he made in its place.

The tab "Later" (`later/`) shows in every tenant and always has the same list, which `putOffItems` reads from all desks: a push to a new desk of a tenant would otherwise leave what he put off on the older one without a way to it. Such a row says "older brief". The tab adds to no count of what waits, so `waiting()` stays 0. A damaged file on one desk must not break the tabs or the circles, which every page asks for: so whatever reads several desks for them does it in `unlessDamaged`. The tab hears of a change only through `linksChanged()`, so whatever sets or ends a mark has to call that. A row names its item in `?later=`, and the brief opens the part "Later" at it.

## Stars (`ea/stars.mts`)

The stars on the cards of a brief are the ids in `stars.json` of the desk, which only a page sets. They follow the pattern of the switch above: `stars.told.json` holds what a `wait` told, `stars.said.json` what `next` named since, and an EA that is asked to hand over hears nothing. A `wait` holds a change back until the stars rest for 3 seconds, so that several quick taps reach the EA as one. A star that rests is not told until a brief brings its card back.

The page moves starred cards to the top of the list and `next` puts their tasks and requests first, followed by the tasks that those need, and both keep the order of the agent inside each group. A star never changes which tasks are ready. It belongs to one id: it rests while the card is done or off the brief, and a fold leaves it behind, because otherwise an agent could star a card with `ea-page fold`.

## Who waits in Slack (`slack/`)

The user turns this on for each tenant in its settings, and it is off at first. The tab shows only in a tenant that has it on. They all show the same list: `slack/server.mts` holds one `Inbox` for the server, with the last good list in memory, and `slack/reader.mts` fills it with one `claude` process for each press of "Check now", in whichever tenant. So two tenants never cause two looks at once.

When one of several tenants turns it off, only its tab goes. When the last one does, the look ends, and the list and the proven id are forgotten. A tenant that the pages no longer list does not count as on, because nobody could turn it off there. No event tells that a tenant left the pages, so while there is a look or a list, the `Inbox` checks every 10 seconds which tenants have it on: it tells the open tabs of a change, and when none is left, it forgets as above. `slack.json` once held one switch for all tenants (`{"on":true}`): it names no tenant, so it turns none on, and the next choice drops it.

The same thread waits in every tenant that has Slack on, so `waiting()` stays 0: a number on each circle would look like several threads.

In a look, the model makes four searches, then reads the threads that code picked from their hits. Code reads sender, channel, time, link and who wrote last from the raw answers of Slack. The model adds only whether a thread waits, and a line about it.

Six rules hold there:

- "Nothing waits" needs a whole look for the right person: each search made with the exact input and answered in the known form, no further page, and each picked thread read to its end. The model answers in good form even when it had no Slack or a call was refused, so its answer proves nothing. A doubt about a search is a `Fault`, and one about a thread makes it `unread`.
- The user id in the searches comes from the model, so Slack has to prove it. The search `from:me` in his direct messages names nobody, and Slack itself knows who `me` is: the sender of its hits is the user. Another id in the other searches is a `Fault`. The server keeps a proven id in memory until no tenant has Slack on, for a week without a direct message of his own. While nothing proved the id, `isProven` is false and the page says that somebody can wait who is not listed.
- The process gets the two tools that read, and the server checks that before its first message. When the connector gets a new tool, each look stops with `changed` until you add the tool to `DENIED`.
- The arguments and the environment of the process hold only values that the server made.
- Text from Slack stays in memory: the raw answers for one look, the list until the next one. A file, a log line, another route and `/` get none of it.
- Every way out of a look ends the process with `SIGKILL`, a signal to the server and an uncaught exception included, because one that hangs ignores the end of its input. Only a `SIGKILL` of the server itself can leave one that hangs.

### Work on a thread

On a thread of the list the user starts new work in a repository, or links the thread to an open card (`slack/start.js`). Both are messages with a `thread`, which `sendThread` in `ea/server.mts` stores on the newest desk of that repository. `threadLinks` of `ea/conversation.mts` reads the links back from the messages of the user, so a link follows a fold, and a brief has no field for it that an agent could drop. A message with `unlinked` takes a link back.

- The page sends the `ref` of a thread, his words, the mode and where it goes. `findThread` in `slack/server.mts` takes the thread from the server's own list, and `threadRef` builds the id and the address from its numbers. Nothing else of Slack may reach a message, and the message route of a brief takes no thread.
- A thread starts only while no card holds it, in any repository. A card holds it while it is open on the newest brief of its repository. The server checks this at the start alone: when an EA opens a finished card again, or pushes on an older desk, two open cards can have the thread, and the list shows the one that holds it and was linked last.
- A card on an older desk holds nothing, because nobody may ever finish it, but the list calls it "In an older brief" and not "Earlier work": two EAs of one repository each have a desk, so that one can still be at work. "Unlink" there starts no EA.
- A link to the card of a ticket draft goes through `isIdea` like any message: only the mode `build` starts the idea. When the draft goes, the idea is back under "Saved for later", and the thread is free.
- `sendThread` looks for the key of a message on all desks of the repository before it judges anything else, so a page whose reply was lost learns that its message arrived.
- While the newest brief of a repository, or a submission beside it, cannot be read, a thread can be in work there without a sign. So nothing starts in any repository until the file is repaired, and the page names it.
- Direct messages outside of threads go on for ever, so their `ref` names the last message, and a newer one can start other work.
- The text of a thread authorizes nothing: `howToStart` in `ea/server.mts` and the `ea-page` skill both say so, as for a ticket. The EA reads the thread with the Slack access of its own session.

### Tests of the reader

In a test, `AGENT_PAGES_CLAUDE` names the program (`tests/fake-claude.mts`), which speaks the lines of Claude Code over an invented workspace. The harness puts a `claude` that does nothing on the `PATH`, so no test reaches the real one. `startPages` ends whatever a server leaves behind, so a test for a leaked process starts its server by itself.

### The user's own Slack app (`slack/api.mts`)

`slack/api.mts` holds the key of the user's own Slack app and checks it, and the settings show the result under all repositories, because one key serves them all, but only while Slack is on for the repository that they were opened from. The list does not use it yet. The key can do whatever the app was ever approved for, so these rules hold it to reading:

- `slack/api.mts` is the only file that knows the address of Slack and the name of the key. `call()` refuses each method that is not in `METHODS` before it opens a connection, and follows no redirect. A method that writes or marks as read never goes in there. `ALLOWED` in `tests/fake-slack.mts` names them a second time on purpose.
- `bin/secret SLACK_USER_TOKEN` reads the key from `Agents/dotfiles` through the service account, with no prompt. Only a press of the button in the settings reads it, never a start, a page that loads or a timer.
- The `deny` rules for this name in `claude/settings.json` keep a Claude agent from fetching the key in the usual ways. They match the text of a command, so a script or a loop over names gets past them, and Pi and `agy` have no such rule. A new way to fetch a secret needs its own rule there.
- One read runs at a time, for 10 seconds at most while the server runs.
- The key stays in one private field while it works, until the server ends or Slack is off in every repository. The settings say when it was read, because a check asks Slack about that key and not about the one in 1Password now. A key that Slack refuses is dropped, because the next press has to find a new one in its place. No answer, a pause or a fault of Slack itself is no refusal.
- A key that does not begin with `xoxp-` never reaches Slack. The log gets only the kind of a fault and the status.

In a test, `AGENT_PAGES_SLACK_URL` names a fake Slack and `AGENT_PAGES_SLACK_SECRET` the program that prints its key (`tests/fake-slack.mts`): with that address set, the real key is never fetched.

## Linear tickets (`linear.mts`)

`linear.mts` reads the open Linear tickets of the user for each tenant that has it on in `~/.cache/grill-page/linear.json`, and `ea/tickets.js` lists them on a brief. It only reads. The same read brings the state of the tickets that the briefs name (`tickets` of a workstream), whoever they belong to. `ea/ticket-state.mjs` says when work and ticket disagree, and the page asks it, so a new brief needs no new read. When Linear refuses the query with the named tickets, the server asks once more without them, so that the list goes on.

Four rules hold there:

- The view of a brief never waits for Linear: the page asks for the tickets in a request of its own, which the server answers from memory, and hears through its stream when there is more.
- The server asks Linear only when a page asks and what it has is old, or once when the EA handles a submission that approves an update or a new ticket, so there is no timer, and while every tenant has it off it reads no key by itself.
- The key of `bin/secret LINEAR_READ_KEY` stays in one private field, and since an error of `fetch` or `execFile` can quote it, such an error is dropped where it happens and only the kind of the fault and the status go to the log.
- The text of a ticket comes from other people, so it is shown as text and never goes into an argument or a launch. A page that starts a ticket sends only its number: `findTicket` in `ea/server.mts` takes it from the server's own list for that tenant, and `ticketRef` cuts the title off the address before an agent gets it.

### Approving an update

A question of a brief can carry a `draft`: a comment for a ticket and its new state. The server only stores what the user approves, and the EA posts it with the `linear` command. Nothing may reach Linear that he did not approve word for word, so these hold:

- `optionsFor` in `ea/brief.mts` words the options and `approvalOf` reads the picks. A brief that sends its own options is refused.
- Submit sends in `approves` each comment as the page shows it, and the server refuses it when its own text differs by one character. So neither a second device nor an old page approves unseen text.
- All of the stored text is in sight. The page shows a comment as it is written (`asWritten` in `ea/page.html`), before and after he approves it, and never draws it as Markdown. `hasHidden` finds the characters that do not show: a brief with one is refused, and so is Submit, where the page offers to remove them from his edit. Only the end of the text is cut, as `linear` does too.
- `approvalIn` in `ea/server.mts` is the one way out to a file. It gives the text only while the approval stands: not after the user opened his answer again, a changed brief, a later answer or `--handled`. A blank draft that stays on the desk after he clears a sent approval is what ends it. `ea-page approved` deletes the files of an earlier run before its own checks. A missing package stops the command before that and leaves them, so the EA posts only in one command with `ea-page approved … &&`.
- A name or a title from a draft reaches the `linear` command only through `argsFile`, a shell array that `ea-page approved` quotes, so no agent has to quote it by hand. The agent does paste the printed paths between single quotes, so a folder whose path would break there is refused before an approval is taken. The command itself stays in sight of whoever approves commands.
- An edit alone is no answer to a draft, unlike to `action.message`, and another ticket makes it another item (`isSameItem`).

### Making a ticket from an idea

An idea under "Saved for later" has the button "Make a ticket", with one list for the place and the text. It sends a message in the mode `ticket` with a `place`, and for Linear the EA answers with a second kind of `draft`: a new ticket. The rules of an update hold for it too, and these come on top:

- The title, team, state, person and text are one text (`writeTicket` in `new-ticket.mjs`), which the page edits in parts. So whatever compares, keeps or approves an edit has all of the ticket, and a new field of a ticket belongs in that text.
- One idea makes one request. `sendMessage` gives back the open request to a second tap or device, whatever its key, size and place, and a brief with a second ticket for the workstream is refused.
- Nothing stores where an idea is. `conversationsOf` lists it as long as none of his messages started it (`isIdea`), and no brief had it as `done` without a draft, or with a task that had begun (`started` in `ea/history.mts`), which is how an idea starts that he asks for in his own words. What was folded into a card does not count. So it is back by itself after "Don't create", a dropped draft or an EA that ended. While no card shows what he wrote about the draft, the list does (`words`).
- `linear issue create` takes no id, so a second run makes a second ticket. `ea-page approved … --create` therefore takes an approval once (`takeApproval`). A later approval for the same workstream counts as taken too until the first submission is handled, and after that while the question has the same words (`takenBefore`). The refusal prints the query that finds the ticket. The server cannot tell whether the EA looked before it marked the submission as handled. Nor can it tell that two workstreams are about the same idea: a draft on another id, also one that the idea was folded into, allows a second create at once. Only the skill, which has the EA draft on the id of the idea, prevents that.
- One idea makes one ticket across both places too. `writeTicket` refuses while a create in Linear began for the idea, until the EA says with `--not-in-linear` that none came of it. `--here` answers only for the place. The server cannot check either word. `approvalIn` refuses a new Linear ticket while the idea has one on this Mac that is not canceled (`madeHere`), and an approval from before that ticket was made stays ended after it is canceled. While the notebook is not known and Tickets is not set to On this Mac, `approvalIn` cannot see the files and lets the create through.
- A finished card that only names a ticket is no work on it, so the ticket can still start from the list and no difference shows. Only the EA can tell such a card from small finished work, so it says so with `isTicketCard`, and the server guesses nothing. `ea-page brief` warns when a finished card lacks the field and nobody began its ticket on this Mac. For Linear it does not, because there the state waits for his approval also after finished work.
- The setting is only the default. A message keeps its own `place`, which a later change of the setting leaves alone, and `placesFor` in `ea/server.mts` says which places are on offer: this Mac wherever the notebook is known, and Linear while it is on or teams are picked. A page from before the choice sends no `place` and gets the default. Any other place is refused, because the default can be the one that needs no approval.
- `linear.json` stores `on` for each tenant with Linear and `isLocal` for each with tickets on this Mac. "Tickets" in the settings shows neither as None.

In a test, `AGENT_PAGES_LINEAR_URL` names a fake Linear and `AGENT_PAGES_LINEAR_SECRET` the program that prints its key (`tests/fake-linear.mts`): with that address set, `bin/secret` never runs.

### Tickets on this Mac (`local-tickets.mts`)

A ticket on this Mac is a file `MAC-<n>.json` in the notebook, in one folder for each tenant (`ticketFolder`). It is JSON in an artifact folder because the lint of the notebook reads links in Markdown, where the words of the user could fail it. `sendTickets` in `ea/server.mts` is the seam: it puts these tickets, each with `isLocal`, into one list with those of Linear, which are there only with Linear on. Each source has its own line for what is wrong, so a fault of one says nothing of the other, and stops no start of a ticket there. Nothing of the files is kept in memory, and a page asks again with each view, because the files can change under the server.

- The user closes one on the page with `api/close-ticket`, and Undo takes that back. `moveOnPage` writes through `moveTicket`, with a line in the history that names him. It refuses when the state is not the one that the page showed, and for Undo also when the closing is not the last move. The same press again gives the same answer, because its first reply can be lost. The page never presses by itself: after a lost reply it only asks `api/closing` what the ticket is now, and he presses again if nothing was saved. A repeat of its own could close a ticket that was opened again meanwhile. A press that closes a ticket which he closed in another way changes nothing and gets the way back of that closing.
- A closing of the user stands against the EA, which can have no news of it yet: `moveAsAgent` refuses another state without `--he-asked`, and takes a line. An agent adds a line with the state `same`, because the state that it knows can be from before his Undo. `pressOn` finds what he pressed by `was`, the state before, which only his entries have and Undo needs. The text of an entry proves nothing, because an agent can write the same one, and the state and the history can disagree after an edit by hand.
- `ea/closed-tickets.mts` tells the EA of it through `wait`, as `ea/stars.mts` does for a star. It finds the news in the histories, so the route notes nothing on a desk, and `tickets.told.json` holds the time of each press that the EA heard. A press rests for 3 seconds, and only a ticket whose work is open on the brief counts, or one whose closing the EA heard of. It starts no EA.
- The user approves none of them, so `ea-page make-ticket` and `move-ticket` write at once. They go through the server, which tells the pages.
- `makeTicket` takes a number with a link that fails when the name exists, so two agents on this Mac get two numbers, also from two servers. Two machines that share the notebook can still take the same one: Syncthing then sets one file aside as `MAC-<n>.sync-conflict-….json`, which the list names and nothing takes for a ticket. `last.txt` keeps the number of a deleted ticket from coming back, because briefs and messages still name the old one.
- One idea makes one ticket: `from` in the file names the desk and the idea, and a second try gets the ticket that is there, or a refusal while a damaged file or a conflict copy names the idea. Only the one server guarantees this, because `makeTicket` looks and then writes: two processes that call it at once can make two.
- The user and agents edit the files, so each is read through a schema, and one that does not fit hides only itself: the list names it, and `moveTicket` refuses to write over it. A move keeps the fields that the schema does not know, also inside the history.
- A message that starts one holds its `file` in place of a `url`, and only the server names that path.
- The files stay in the list whatever the setting is. `ofLinear` keeps their numbers, also those of deleted ones, out of the query to Linear, which could refuse it. A ticket of a Linear team with the key `MAC` whose number a file has or had is named and not listed, because a number leads to one ticket everywhere on the page. While the folder cannot be read, Linear is asked for no number of that form, but none is hidden either.
- The attachments of an idea are only paths into its desk, which git does not keep.
