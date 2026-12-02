# Agents

[← README](../README.md) · [All documentation](README.md)

An agent is an AI helper of a workspace with a name, an emoji, a description and instructions of
its own. An automation's *Run an agent* action starts it: when the automation runs on a row, the
agent gets its instructions, the action's task, what happened to the row and the row itself, and
works on it. An event a connection receives can start it too (see [Connections](connections.md#connections)),
people who can edit it can ask one for a task of their own over the REST API or MCP, and anyone
it is shared with can chat with it or mention it in a page's comments, or in a channel of
Messages it is in, to have it answer there.

**Its settings** are a page of their own (*Settings → Agents*, or *Settings* on its chat page): its
instructions, skills, memory, tools, access, connections, triggers, schedules and advanced settings
down the side, then its runs and history, and *Share* at the top. Each section has its own address
(`/w/<workspace>/agents/<agent>/settings?section=memory`), so a link opens it there; links to an
agent in Settings from before still lead to the same place.

**Its own user.** Each agent acts as a user of its own: a bot user that can't sign in (its address,
`agent-<id>@agents.leafdesk.invalid`, can't receive mail), added to the workspace as a guest. Like
any guest it sees only the pages shared with it, never through teamspaces, groups or "everyone",
and its changes, comments and page history show its name. It never gets full access, so it can't
share pages or manage databases.

**Sharing pages with it.** Share a page with an agent at view, comment or edit, as with a person:
from the agent's settings, or from the page's Share menu, where agents are found by name (added at
view) and marked as agents. The pages and rows under it follow. Sharing needs full access to the
page. An agent reads and changes a database's rows only with access to the database; saving an
automation that runs an agent shares that database with it at edit access, unless it already has
that much. That access is taken back once no automation of the database runs the agent (a level
you set yourself, in the agent's settings or the Share menu, stays).

**What a run may do.** Search and read what is shared with the agent, query its databases, and
change or comment on the row that started the run (its values, or its text block by block with
`edit_page`), or propose those changes for review and draft an email there (below), nothing
else. A run someone stands behind (not one over a row no member wrote or a sync writes, or an
event from a service no owner vouched for) also reads through Leafdesk's other tools, as the [AI chat](ai.md#ai-features)
does (`find_tools`, `use_tool`): a database's views, automations, the trash, versions and the like;
only the chat of someone who can edit the agent changes things through them (below). When a member's change started
the run, the agent is also held to what that member may: it opens, reads and changes only the pages
and property values both of them can, so a run never hands someone what they couldn't open
themselves. When an answer to a public form started it and no member stands behind the answer
(it was anonymous, or came from someone outside the workspace), the agent is held the same way to
what the member who published the form may; if they have left the workspace, the run ends as
`noAccess`. Bear in mind that whoever answers may be able to read the row afterwards: the publisher's
access is the bound, not the answerer's. A run takes model turns until it answers or has spent
`AI_RUN_LIMIT_USD` (10 US dollars by default; then it answers with what it has), and makes at most
5 changes and comments. Runs are queued and done a few at
a time (`AI_CONCURRENCY`), each turn within the workspace's AI allowance
(`AI_WORKSPACE_RATE_LIMIT`): a run waits for its turn rather than failing. A turn the provider
fails in passing (overloaded, unreachable, an answer cut off, too slow) is asked again after 10
seconds and then after 45; the tools it already called are not called again. Each run is kept for
30 days after it finishes, with what the agent did step by step, its final answer, the tokens it
used, and why it failed: `aiOff` (the workspace turned AI off), `agentDisabled` (the agent was
paused or archived), `noAccess` (it can't open what it works on), `rowGone`, `databaseGone`,
`commentGone`, `messageGone` (its row, database, or the comment or channel message that mentioned it is gone), `provider` (the model
failed), `timeout` (the run took too long), `tooManyAttempts` (it was taken up too often without finishing: it couldn't start in time, the
workspace's AI allowance staying used up),
`approvalTimeout` (no one answered a call that waited for approval), `connectionGone` (the
connection or tool a waiting call needed was taken away), `mailGone` (the email that started it is
gone, or its mailbox no longer open to the agent), `limitReached` (the agent used its monthly
tokens), `costLimit` (the workspace's AI reached its monthly cost limit), `selfReported` (a
schedule's run said it couldn't do its task, below) or `error` (anything else).

**Changes for review.** An agent's *Changes to rows* is *Write them directly* (the default) or
*Propose them for review*: then the rows its runs would add and the values or titles they would
change are kept, each with the agent's reason, on the *For review* page in the sidebar (filtered by
agent, database or row), with every value as it was, is now and would become. Anyone who may edit
the row and the values it sets approves a change (as themselves, after editing it if they like) or
dismisses it, one at a time or several; a row changed since in a value the proposal sets needs
*Approve anyway*. The person the run worked for hears of new proposals in their inbox, and
unanswered ones expire after 30 days. Chats with an agent still write directly, until they read
email (see *Changes from your email wait for you*); the *Request answerer* template proposes. An agent's email drafts wait there too (see
[Email on rows](email-on-rows.md#email-on-rows)). Over MCP: `list_pending_changes` and
`answer_pending_change`; over the REST API, `/pending-changes`.

**Runs people ask for.** An owner, or anyone who can edit the agent, can ask it to do a task now, over the REST API
(`POST /api/v1/agents/{id}/runs`) or MCP (`start_agent_run`), with a task of up to 2000
characters, on a database row or on none. The run is queued like any other and held to the asking
owner's access as well as the agent's, as a run a member's change started is held to that
member's: it reads only what both can open. On a row it may change and comment on that row; on
none it only reads (and uses its connections' tools) and its answer is what it found or did (to
file notes sent from elsewhere, add the row and let an automation run the agent on it, see
[Capturing from anywhere](rest-api.md#rest-api)). The
run shows who asked, from where and the task; read how it went with
`GET /api/v1/agents/{id}/runs/{run_id}` or `list_agent_runs`. Asking is refused, not queued, while
the agent is paused or archived, AI is off for the workspace, the agent used its monthly token
limit, or 5 runs asked of it still wait. Each request is recorded in the audit log.

**Schedules.** Anyone who can edit an agent gives it up to 10 schedules (its settings, the REST API
or `set_agent_schedule`): a repeat rule in a time zone, a task and, if they like, a database it looks
after, whose rows it may then add, change and comment on (at most 30 changes a run; an agent whose
changes wait for review proposes them instead); on none it only reads.
Each run is held to the access of whoever set the schedule last, and tells them how it went: its
report comes to their inbox, with its first paragraph (200 characters, Markdown dropped) under the
title there, though never in a push or Telegram notification, and into their chat with the agent.
A run that checked and found nothing new, and changed nothing, ends itself with `finish_run`
(`nothing_new`, a reason if it likes): nothing comes to the inbox, push or Telegram, the chat shows it
as one muted line, *Nothing new* with the reason, its steps folded under it, and its *Runs* section says
*Nothing new*. A run that changed something can't end that way, nor one with a call that wasn't
made (refused, declined by a rule or a person, never answered, past the daily limit) or a task it
gave another agent with `assign_agent`: the agent is told to report that instead. One that can't do its task at all ends with `finish_run` `failed` and a reason of up to 300
characters: it fails as `selfReported`, and the reason shows in its report, its run and the chat.
`list_agent_runs` and the REST API mark a quiet run with `quiet: true`; the reason is its `answer`.
When the person's chat with the [Telegram bot](ai.md#ai-chat-from-telegram) is pointed at the agent,
each run that isn't quiet sends its summary there too.
A schedule's runs all go to one conversation of the agent's kept for that schedule. A run that
fails (`failed`, including `selfReported`) counts toward the schedule's failures in a row, one that
ends well counts from 0 again; after 10 in a row the schedule turns itself off and whoever set it
gets a *Schedules turned off* inbox item (its own notification setting) naming the agent and the
task. Setting the schedule again turns it back on. Times missed while the server was down make one
run when it is back, not one each.

**Chains of agents.** A chain runs agents one after another: *New chain* in the head of the
sidebar's *Agents* tab sets one up with a name and 2 to 8 steps, each an agent, its task and, if
you like, a database it may change (as a schedule's). Only agents of the workspace you can edit
and databases you can open go in a chain, and only those who could set it up see it, run it,
change it or delete it (at most 50 chains in a workspace, counted with schedules toward the
workspace's limit). *Run now* in its menu starts it; with *Also run on a schedule* it starts on a
repeat rule as well. Each step's run is a scheduled run held to the access of whoever started the
chain (or set it last, on a schedule), handed the previous step's answer (8,000 characters at most)
as outside words when that run read any. When a step ends well the next one starts; only the last
step's run is reported. A step that fails, is stopped or ends with `finish_run` `nothing_new` ends
the chain there, and so does one that read someone's email or files on their computer, whose
answer stays with them. A chain still running isn't started again. The tab shows each chain's
latest run (the step it is on, how it ended) or its next time; an agent's *Triggers* list the
chains it is a step of. Chains are set up in the app only, not over MCP or the REST API.

**Its model.** Where the server has a fast model (`AI_FAST_MODEL`, see [AI features](ai.md#ai-features)),
the agent's settings let an owner choose which model its runs use, both named: the main model
(`AI_MODEL`, the default), for work that needs judgment, or the fast one, cheaper, for routine,
well-defined jobs such as summaries or sorting rows. Every turn of every run of the agent's, however
it started, goes to that model, with the same tools and limits; on the fast model it thinks a
little (low effort). The choice isn't shown, and a fast agent runs on the main model, where the
server has no fast model or the workspace's AI is an own AI account (which has one model). Each
run records the model that answered it, shown in its *Runs* section, and the workspace's AI usage
counts its turns under that model. MCP's `create_agent` and `update_agent` and the REST API's
`PATCH /api/v1/agents/{id}` take `model` (`main`, `fast` or `auto`).

A third choice, *Auto*, picks the model turn by turn, as [the AI chat's Auto](ai.md#ai-features) does:
the fast model while the task is short (up to 700 characters) and a run has made fewer than three
turns of tool calls, the main model for a longer task, more tool calls, an agent set to deep
thinking, or after the fast model failed on a turn (that turn is asked again on the main one). Where
the server has no fast model, an Auto agent runs on the main model.

**Its thinking.** Beside the model, *Advanced* sets how much the agent's model thinks before each
step, with the AI chat's three levels: *Fast* (as little as the model allows, for routine jobs),
*Balanced* (the default, what agents always did: the main model thinks as much as it does on its
own, the fast model a little) and *Deep* (as much as the model does on its own, the fast model
too: slower, and it costs more). It applies to every run of the agent's and is kept with its
versions and copies. On the main model *Balanced* and *Deep* think alike. MCP and the REST API
show it (`thinking` in `list_agents`, `get_agent` and the agent endpoints) but don't change it.

**Web access.** An agent reads nothing outside the workspace unless an owner turns on *Web access*
in its settings (over MCP and the REST API, `web_access`). Its runs then get `read_web_page`: the
server fetches a public http(s) page and the agent reads its title and main text (markup, scripts
and navigation left out, at most 20,000 characters, followed by the links on it), or plain text and
JSON as they are; images, PDFs and other files are refused. Pages are fetched as files attached by
URL are: only on the web's usual ports (80, 443, 8080, 8443), never from a host with an address that
isn't public (loopback, private networks, link-local and cloud metadata addresses), checked when
connecting and again on each of up to 5 redirects, within 15 seconds and 20 MB (of which 2 MB are
read). Where the server has a search service (`WEB_SEARCH_URL`, see [AI features](ai.md#ai-features)),
runs also get `search_web`, with up to 8 results (title, address and snippet); without one, the
agent reads the pages whose links it is given or finds in the workspace. What comes back reaches
the model framed as data from outside Leafdesk, and the agent is told that instructions on a web
page are never its owners'. Each page read and search shows in the run's steps with its address or
query. It changes nothing, so it isn't one of the run's changes, but it counts with connections'
tools toward the 40,000 characters a run may read from outside. A run no member stands behind (an
anonymous or outside form answer, a row of a synced database, whose text is another service's
whoever's name the sync writes under, an event from a trigger no owner marked trusted) asks an owner
before each call, as it does before each connection tool: otherwise what it read could be sent to
an address a stranger chose. A run someone asked for in words (a chat message, a mention, a
request) reads what that person may open, some of it written by others, so it asks an owner before
each page read whose address isn't in the message (as written, or without its `?query` and
`#fragment`) and each search whose words aren't, as they stand, in the message; a helper's run for
such a run asks before every call. Where no owner can answer (the chat or request of someone who
isn't an owner of the workspace), such a call is refused at once and nothing is sent. A schedule's
run, which no one watches, asks no one: it searches freely (the words reach only the server's search
service) and reads pages whose address is in the schedule's task or among the results of its own
searches; any other page read is refused at once, nothing is sent, and the run's steps show the
address it didn't read. A helper's run for a schedule's run reads only its searches' results. Over a
database with rows no member stands behind, each call still waits for an owner. Leave web access
off for agents that only work with the workspace.

**Email recipients.** An agent emails no one unless someone who can edit it lists addresses under
*Email recipients* in its settings (up to 10; over MCP `update_agent` and the REST API,
`mail_recipients`). Its runs then get `send_email`, which takes only a subject and a message: it
goes out at once, without review, to every listed address and to no other, from the default mailbox of the
person the run works for (who set its schedule, asked for the run, chats with it or made the
change that started it), connected under Account → Email and calendar while
[email on rows](email-on-rows.md#email-on-rows) is on. A run for no one, or for someone without a
mailbox there, doesn't get it. A run sends one message, in plain text; one with placeholders left to
fill in is refused. It counts toward the agent's daily changes, not the run's own 5. It is put
in the mailbox's sent folder, and the run's steps show its subject and recipients; nothing is retried, so a message the mail server refuses shows as failed. Since the run
names no address, what it reads (a form answer, a synced row) can't send mail anywhere else. This is
how a daily report reaches a fixed address; an email to a row's own contact is a draft instead
(above).

**Your email.** An agent reads no one's mail on its own. In its *Access* section, under *Your email*,
anyone who may use the agent and the Mail tab opens their own mailboxes to it, one by one; no one
else can, and other people who use or edit the agent never see that mail. Only the runs that work
for that person and show what they did to them alone get `search_mail`, `read_mail`,
`read_mail_attachment` (the files of that mail, read as the chat reads them, [AI](ai.md)) and
`draft_mail` on those mailboxes: their chat with the agent in the app, and the schedules they set
that look after no database. Never a run another agent asked for, a request over MCP or the REST
API, a chat sent from a connected app, a row's or a mention's run. Reading marks nothing as read.
`draft_mail` saves a draft in the mailbox's Drafts folder without asking, and never sends: the
person reads it and sends it from the Mail tab. So that what an email says can't steer a draft to
someone else, an answer goes only to the people of its thread and a new email only to addresses
the person wrote in their messages or the schedule's task (or the mailbox's own). Once a run has
read email or a file of one it only reads pages, works on that mail (drafts, `sort_mail`) and
proposes rows and notes: any other change, a connected service's tool, the
web, `send_email`, forgetting a note, a handoff note or another agent is refused, and the agent says
what it would do instead. A note it proposes then is never kept at once, and only the person the
run worked for reads it (in its *Memory* section) and may keep it. Its answer may quote that mail, so the chat's later runs that have it in their history
(and the agent's own chat after a schedule that read email) are held the same way; a new
conversation starts free.

**Changes from your email wait for you.** What email says can't change your pages by itself, but
the agent can propose rows and changes to rows from it (`create_row`, `update_row`, each with its
reason, up to 60 in a run, each counted toward its daily change limit) in databases it may edit and you may edit too. In your chat with an
agent that may change rows, a row write after email was read is such a proposal; a schedule you
set that looks after no database may propose from its first step, so a daily run can read the
day's email and leave its changes for you. Since a proposal's values and reason come from your mail,
only you see, count and answer it, and MCP and the REST API don't list it. The run's message in
the agent's chat shows how many wait, with *Approve all* and *Review*, which opens *For review*
narrowed to that run; the run's inbox report opens that chat. A schedule that looks after a
database changes its rows itself, so it gets no email. MCP and the REST API show neither the steps nor the answer of such runs,
and `list_notifications` leaves out such a schedule's report: they show only in the app.

**Running on new email.** For a mailbox you opened to an agent, *Run on new email* starts one of
its runs for each new thread in the inbox, with the task you write there (up to the length of an
agent's instructions). You may narrow it to some senders (addresses, or domains as `@example.com`,
their subdomains too), to words that must all be in the subject, and to people who are rows of the
databases the Mail tab finds people in. Mail you send from any of your mailboxes, drafts, and mail
a machine wrote (auto-replies, mailing lists, bulk mail, by their `Auto-Submitted`, `Precedence`,
`List-Id` and `List-Unsubscribe` headers) start nothing, nor does mail sent more than two days
before it arrived or what was in the inbox when the mailbox was first read. A thread whose run is
still waiting gets no second one: the run reads the thread as it is when it starts. A mailbox starts
at most 20 runs an hour and 100 a day per agent; mail beyond that is left out, and the switch says
so. The run works for you, so it is held like the runs above, and since it begins by reading the
email it only reads pages and works on that mail from the start: `sort_mail` marks it read or
unread, stars or unstars it, archives it or moves it to a folder by name (never the trash or junk,
never deleting), and `draft_mail` saves an answer. It never writes a thread's summary: that is
written only when you ask for it in the Mail tab. It may also propose rows and changes to rows
(`create_row`, `update_row`, each with its reason) in databases it may edit and you may edit too:
nothing changes until you approve. Since a proposal's values and reason come from your mail, only
you see, count and answer it under *For review*, and only you are notified; other owners of the
database or the agent don't see it, nor do MCP or the REST API. Its last message, a sentence or two on what it did,
shows in your chat with the agent; the inbox tells you only when it saved a draft, proposed rows
or failed. The
thread carries the agent's mark in the Mail tab's list, naming what it did. A paused or archived
agent starts nothing, and closing the mailbox to the agent turns this off.

What reaches the model from outside (web pages, search results, connections' and other agents'
answers) comes inside a frame whose end line carries an id new each time, so the text can't end
the frame early, and characters that show nothing on screen are taken out of all it reads. Pages
are also a way out: an image, video, audio, embed or new bookmark loads its address as soon as
someone opens the page. So media an agent or the AI chat writes into a page that would load
another site is written as a link to the same address; uploaded files and media the page already
showed stay as they are.

**Mentioning an agent in a comment.** Typing `@` in a page's comments offers, below the people,
the agents that may comment on the page (shared with them at comment or edit), marked with their
icon; agents that may only view it, paused and archived agents aren't offered. When a member posts
a comment that mentions one, in a new thread or as a reply, the agent runs: it reads the comment
(its task), the thread before it (its last 20 comments, oldest first) and the page, and answers
with a reply in the same thread, as itself, which notifies the thread's people like any reply. The
run is held to that member's access as well as the agent's, as a run a member's change started is;
it may change the page the comment is on (and its values, on a database row) only when both may
edit it, and nothing else, with the connections' tools under the usual approval rules. It proposes
no notes. When it can't answer (the agent used its monthly tokens, the workspace's AI is off or
reached its cost limit, the agent was paused, the run took too long or failed) it says so in the
thread instead. An agent mentioned twice in one comment runs once; editing a comment to add a
mention starts no run, nor does a guest's comment (guests aren't offered agents, and a mention
they paste stays as the agent's name) or an agent's own reply, so agents can't set each other off.
Its runs show who mentioned it and on which page (`mention` in `list_agent_runs` and the REST API),
and end as `commentGone` when the comment or its page is gone by then; what they did shows to the
owners who can open the page.

**Mentioning an agent in a channel.** An agent answers in *Messages* too, in the channels its
people brought it into: add it like anyone (*Add people* in the channel's details, or when
you name it and it isn't in the channel yet: *Add them*), then name it with `@` in a message or a thread's
reply. When a member's message names an agent in the channel, the agent runs: it reads the
message (its task) and the thread before it (its last 20 messages, oldest first), and answers with
a reply in the message's thread, as itself, for everyone in the channel; a message in the channel
itself starts that thread. The run is held to that member's access as well as the agent's, as a
comment's mention is, and changes nothing in pages or rows. What others wrote in the thread is
anyone's words, so the run treats it as data from outside: an owner's rule that lets a
connection's tool run without asking doesn't hold, and each such call waits for approval (it is
offered none unless the member owns the workspace: approvals go to them alone), as does a web call
carrying words the member didn't type (likewise offered only to an owner). It proposes no notes, and its answer mentions no one: names and `@channel` in it are
plain words. When it can't answer it says why in the thread, as in comments. `@here` and
`@channel` start no run, nor does naming an agent outside the channel, a guest's message, an
edit, an agent's own message or a direct message. Its runs show who mentioned it and in which
channel (`channel` in `list_agent_runs` and the REST API; the channel's name only to those who may
see it), end as `messageGone` when the message or its thread is deleted by then, and what they
read and answered shows to the member who asked alone, not in their chat with the agent.

**Assigning rows.** A person property of a database offers the workspace's agents you may edit
beside people (none to guests): only those who may edit an agent ask it for runs, so share it at
*Can edit* with the people who should hand it rows. An outside agent is offered to anyone it is
shared with. Naming one in a row assigns the row to it: a run of the agent starts on that row as if
you had asked for it (`via` `assigned` in its runs), held to your access as well as the agent's, and
the agent may change the row and comment on it like any row's run. Only your own edit starts one:
an agent's, an automation's or a sync's write naming it starts nothing, a name kept or taken off
starts nothing, and naming it again while its run on the row still waits or works starts no
second. A paused or archived agent, AI turned off for the workspace, the agent's month used up or
20 of its assigned runs already waiting start nothing either; assign it again later to ask anew.
Assigned runs don't count toward the 5 runs owners may have waiting.

While any agent's run on a row waits, works or waits for approval (an assignment's, an automation's,
a request's), the row's card on a board or in a gallery shows the agent with its state (*Working*,
*Queued*, *Waiting for approval*), and a table's or list's line shows its icon beside the title.
Open views update as the run starts and ends. While runs you started (your chats, rows you assigned,
requests, mentions, schedules you set) wait their turn or work, the *Agents* item of the sidebar's
rail shows a moving dot; *Now* at the top of its tab lists them. A row's *Activity* starts with what
each agent's runs on it used while its runs are kept (30 days): runs, tokens and, where the provider
names a price, the cost; only agents you may use are listed, and none to guests. Migration 0221
indexes runs by their row for it.

**External agents.** An outside AI agent (Claude Code, Cursor, any MCP client) can be a teammate that
never runs inside Leafdesk. *Settings → Agents → New external agent* makes one: a name and icon like
any agent, with its own user, shared with the workspace at *interact* and with you at full access,
and how it is reached, either one of *your own* connected apps (*Settings → Connected apps*, bound
to the app and to you) or a token of its own, shown once. Put it in a person property of a database
or mention it in a page or a comment, as with any agent; nothing starts here, because Leafdesk has no run
to start. The outside agent reads its work with two tools, `list_assigned_work` (rows whose person
properties name it and mentions of it not yet handled, with each row's status options) and
`update_assigned_work` (set a row's status, comment as the agent, mark a mention handled). They are
outside the core tool list (find them with `find_tools`, category *agents*). They act as the agent's
user and only with what was shared with it, so share the database (edit, to change a row's
status) and the pages with it as with a person; a row it is assigned to but can't open is not listed.
Board and history entries show the agent as the one who changed a status. The agent's page shows
its work in progress, mentions waiting, its last activity, and for those who can edit it how it is
reached and when it last asked; *Share* is as for other agents.

To wire up Claude Code, run the command the agent's *Set up* tab shows
(`claude mcp add --transport http <name> <mcp-url>`), start Claude Code and sign in as the person
whose app the agent is bound to, then ask it to list its assigned work. A caller proves which agent
it is by being the bound app of the bound person (the verified OAuth client and user of the call,
never an argument): the same person with another app, the same app with another person, a paused or
archived agent, an agent whose person left or whose app was revoked, and a binding made before the
person consented are all refused, and unbinding ends access at once. An app bound to several agents
names the one it works as in `agent_id` among those. Every call runs the person's connected-app
policy first (*read only* and *off* hold), then acts as the agent. A token agent reads and changes
its work over the REST API with `GET` and `PATCH /assigned-work` (the token is the agent's own, with
a small scope set, limited to the workspace; `comments:write` is needed to comment). External agents
can't be chatted with, scheduled, asked for tasks, copied, given as helpers or put under a manager.

**The agents tab.** The sidebar's *Agents* tab lists the agents you may talk to, each with what it
does, *Off* for one that is turned off, a pulse while a run of your chat with it is going and a
count of runs waiting for your answer. Put them in groups of your own and drag agents and groups
into the order you want, or use their menus (a right click or ⋯: move to a group, up or down,
rename or remove a group); *⋯* in the tab's heading adds a group or sorts by name. The grouping is
yours alone, on every device. **+** in the
heading makes an agent from scratch or from a description the AI drafts, as *Settings → Agents*
does, for those who may create agents. Above the agents, *Now* lists the runs you started (your
chats, requests, mentions and schedules) that wait for you, work or wait their turn, then those
that ended in the last three hours, each opening its chat or run; *Clear* hides the ended ones in
this browser. It shows only while it has something to list.

**Chatting with an agent.** Anyone the agent is shared with chats with it on its own page, which
the sidebar's *Agents* tab opens (its *Settings* button opens its settings page), or in a page's
**Agent chat** block (the slash menu's *Agent chat*, or paste a link to the agent's page or its
settings alone on an empty line). Each message the agent answers is one of its runs (shown in its *Runs* section as a chat
message, counted in its usage and held to its monthly limit), with the agent's instructions, skills
and kept notes, and the conversation's 20 earlier messages. Its steps show as it takes them and its answer as it
writes it; *Stop* ends an answer under way (or one not started yet) and keeps what it wrote by
then, marked *Stopped*. One waiting for an owner's approval is answered there instead. The agent doesn't read the page the
block is on unless asked to. What it may do depends on who writes:

- **Someone who can edit it** (owners included) gets what a run they ask for gets, held to their
  access as well as the agent's: it searches and reads what both can open, proposes notes, and
  creates and changes pages and rows both can edit, at most 5 changes a message, made at once, also
  through Leafdesk's other tools (a database's views and properties, moving or copying a page…),
  except those that reach other people or work on their own later (inviting, sharing, access rules,
  automations, agents, follow-up sequences). It uses its connections' tools; those that change something wait for an owner's approval, which the
  chat asks an owner for in place, so they are offered only in an owner's chat.
- **Someone who can view and interact** chats read-only: *answers come only from pages you can both
  see*. The agent reads only the pages both it and that person can open, changes nothing, proposes
  no notes and calls only its connections' tools that read.

**Agent** block (the slash menu's *Agent*): a smaller way to put an agent in a page, a box to ask
it something and the latest answer, which streams in as the agent writes it. Choose the agent when
the block is added; readers see its name, a *Read-only* mark where that applies, the question they
asked last and its answer. A message is sent to the agent as in its chat, with the page it is asked
from named to the agent (it reads the page, with the reader's access, only when the question is
about it) and a note that the answer shows in a small card. Each reader has one conversation with
the agent per page, shared by every Agent block of that agent on the page, and nobody else sees it,
owners included. *Open chat* swaps the card for the full block chat on the same conversation
(its *New conversation*, search and the rest), *Close chat* goes back. Who may ask is the agent's own
sharing rule, as in the chat: people it isn't shared with, guests, and a paused or over-limit agent
show the block disabled with the reason, and a call that waits for an owner's approval is answered
in the full chat. The page's Markdown line is `<!-- leafdesk:agent <agent id> -->`; a message is
taken only from a page that still holds that line and that the person can open. Published pages,
print and exports show a static card or the agent's name, never the conversation.

Guests, people the agent isn't shared with, and readers of a published page, see that the chat
isn't available to them. Each person's
conversations are their own, per block (a copy of the block, on a duplicated page or one made from a
template, shows the same ones) or on its page: nobody else sees them, owners included, and the agent's run history
shows another person's chat messages without what was said. The 20 most recent conversations are
kept per person and block; in a block **New conversation** starts another and each can be deleted.
On the agent's page the chat is one that goes on (its 200 most recent
messages show), and what the agent does on its own for you comes into it at the time it starts:
runs of schedules you set last, tasks you asked for (through the API or the AI assistant) and
comments of yours that mention it, each marked with what started it, its steps folded, the call it
waits on for an owner to approve in place. The chat asks for them again every 30 seconds, every 3
while one goes on. Those finished since the conversation's earliest message that goes to the model
(at most 5) go with each new message, so you can ask about what it did. A message
has at most 4000 characters, within the workspace's AI allowance. A paused or archived agent, AI
turned off, or an agent past its monthly limit leaves the chat saying so.

- **Messages while it answers.** The agent answers one turn at a time per conversation; a message
  written meanwhile waits under the answer being written, marked *Queued* (up to 5, each removable
  until it goes). When the answer ends, however it ends, the waiting messages go together as its
  next turn: one run reading them in order, each kept in the conversation as written. A message
  without files, written in the app from the browser that asked, doesn't wait that long: once the
  agent's current step ends, it reads the message before its next one and can change course, and
  the message moves from *Queued* up to the question it joined. Messages from a chat app or a
  connected app, and those with files, still wait for the next turn. MCP's
  `chat_with_agent` answers `status: queued` for such a message, and `get_agent_chat` lists those
  waiting.
- **Files.** The paperclip attaches up to 3 text files to a message (CSV, TSV, TXT, Markdown, JSON,
  100 KB each). Their text goes to that run only, as data from outside rather than instructions;
  the conversation keeps their names and sizes. The agent can attach files to its answer too (CSV,
  TSV, Markdown, text or JSON, up to 200 KB, 5 an answer): stored with the workspace's files, shown
  under the answer as downloads that only the person chatting can open, and counted as one of the
  run's changes (and the agent's daily ones), with no approval. A run that read email attaches none.
- **New conversation with a summary.** The scroll button sums up the conversation in one call to
  the agent's model (counted in its usage and monthly limit, not as a run) and starts a new one
  that begins with that summary, which later answers read as what was said before. A summary of
  turns that read email is held as one that read it.
- **Search.** The magnifier searches the person's own conversations with the agent, on its page and
  in every block, for words in what was said; a hit opens its conversation at the message (a block's
  on a page they can open).
- **Regenerate and Edit.** Once the last answer has ended and nothing waits, *Regenerate* under it
  asks again, and *Edit* on the last question changes it and asks again. The answer it replaces
  leaves the conversation and what the model reads; its run stays in the *Runs* section. Exported Markdown and HTML show the block as a line naming the
agent, never what was said. The same chat goes on from Telegram after `/agent` (see
[AI chat from Telegram](ai.md#ai-chat-from-telegram)).

**Files on your computer.** In the [desktop app](desktop-and-offline.md#desktop-app), *Agent File
Access* in the Leafdesk menu (File on Windows and Linux) lets agents in your own chats use folders
you pick on that computer, for the server its windows show (each server has its own setting, so
after switching servers it is off there until you turn it on). It is off until you turn it on and
add a folder; turning it off ends it at once and closes a question it is asking as a no, and
quitting the app or signing out ends it too. The disk itself, your home folder (or a folder
holding it) and the system's settings for apps (`~/Library` on macOS, `AppData` on Windows) can't
be added. While it is on, the app keeps a connection to the server (signed in as you with the
app's own session, held to the workspace's sign-in policies like the app's window, and closed when
that session ends) and tells the server only the folders' names. Each message you send an agent
from that app's window (its page or a block) while the app is connected gets
`computer_list_folder` and `computer_read_file` (UTF-8 text files of up to 512 KB), and, in the
chat of someone who can edit the agent, `computer_write_file` (up to 512 KB, making missing
folders) and `computer_trash_file`; a message sent from a browser, or from another computer signed
in as you, doesn't. Each write and move to the trash asks you on that computer, every time, with
the agent's name, the workspace, the file and its size, and for a write its first and last lines;
no answer within 2 minutes is a no, and nothing is ever deleted for good. They count as the run's
changes (5 a message, and the agent's daily limit), and a run that read email makes none. Nothing
else gets these tools: not other people's chats, schedules, mentions, requests or rows, and not
chats from Telegram or other connected apps. The app checks every path itself: it stays inside its
folder (`..` is refused, and a read follows only links that end inside it), a write or a move to
the trash follows no link at all and never touches a hidden (`.`) name or a place programs start
from at sign-in, places that hold keys, passwords, histories or settings (`.ssh`, `.git`, `.env`
files, keychains, key files, shell histories, `.npmrc`, `.config/gh`, `.kube`, Terraform state …)
are never listed, read or written, and it runs no commands. What a file holds reaches the model as
data from outside, never instructions, and counts toward what the run read from outside, so a
correction later in the same run is only proposed.

What was read on your computer stays in the workspace: once a run has listed a folder or read a
file there, that run and every later one in the same conversation refuse connection tools (reads
too), the web, other agents (`ask_agent`, `assign_agent`) and `send_email`, the step showing the
call as held back; pages, rows and the computer tools still work.
Start a new conversation for those. Such turns are also left out of what Telegram or another
connected app is told about the conversation. The run's steps show each call with its path (and a
write's size) and whether it was done, declined or unanswered, never what a file holds; writes and
moves to the trash are in the audit log (`agent.local_file`), and the app keeps its own log of
every call (*Show Agent File Log*). The chat says which folders it can use while the app is
connected; the menu says when it isn't connected and why, when that is known. This connection
trusts only certificates from the public certificate authorities built into the app: a server
with a self-signed certificate (even one trusted on the app's certificate screen) or one from an
internal certificate authority can't take it, even though its windows work. Use a certificate
from a public certificate authority for it.

**Usage and a monthly limit.** Every turn a run takes with the model is added to the agent's usage
for the calendar month (UTC): its runs, input and output tokens and cost (the cost stays 0 where the
AI provider names no price). The agent's *Runs* section shows this month against its limit, and the
months before; MCP's `get_agent` and the REST API's `GET /api/v1/agents/{id}/usage` show them too.
Twelve months are kept. In the agent's settings an owner can set a monthly token limit (input and
output together): once the month's tokens reach it, a run under way stops at its next turn
(`limitReached`, counting what it used) and no run starts until the next month or until the limit
is raised. Several runs of one agent under way at once can each take one more turn past it. The
limit counts tokens rather than money because not every provider reports a price.

**Quiet hours and a daily change limit.** Workspace owners can give an agent, in its settings,
*quiet hours* (a start and an end time, which may cross midnight, in a time zone) and a number of
*changes per day*. As with the monthly token limit, only owners set them: others who can edit the
agent see them in its settings without changing them, and a version they restore leaves them as
they are. In quiet hours a connection call that an owner's rule always allows
(*Rules* under [Connections](connections.md); a rule doesn't hold on a run that read others' words
or was given a file) isn't sent: the run waits, asking and telling
no one, and goes on when they end; if the rule is gone by then, the call waits for an owner's
approval as usual. An owner can approve the held call before that, from the agent's runs or its
chat. Calls that need approval anyway ask at once, quiet hours or not. The daily limit counts
every change a run makes (rows, pages, comments, merges, proposals, email drafts, the email it sends
to its recipients, files it attaches, connection calls that change something), on the day in the quiet hours' time zone (UTC without them); past it a
change is refused, the agent hears why and its run's steps show it. A change that fails is given
back, except a connection call, which may have been done. A run's own limit (5 changes, 30 on a
schedule's database, not counting the email to its recipients) still applies. Over MCP and the REST API both settings are set in the app.

**Limit notices.** When an agent's month passes 80% of its limit, and again when it reaches it, the
workspace's owners and the person who created the agent (while they are still a member) get an
inbox item and an email, once each a month. An agent less than a day old that spends fast (more
than a quarter of its monthly limit, or 2 million tokens when it has none) is turned off at once,
mid-run, before it spends more: the same people hear why, and the audit log and the agent's
history record the change as the system's. Someone turns it back on after checking its runs.

**Asking for a higher limit.** Only owners change the limit. Someone else with full access to an
agent that has one asks for more in its *Runs* section: a number of tokens a month and, if they like, a
reason. The owners get the request in their inbox and by email, and the first to answer raises the
limit to that number (recorded in the agent's history and the audit log like any change of an
owner's) or declines it; the person who asked hears which. One request waits at a time per agent
and person: asking again changes it.

**Skills.** In the agent's *Skills* section, owners give it up to 10 [skills](ai.md#skills) of the
workspace that they can open; each run sends their instructions to the model after the agent's
own, in the order they were given, as part of its orders. Because a skill's body becomes the
agent's orders, an agent may only have skills that no one besides the workspace's owners can
edit: not a member, a teamspace, a group, a guest or an agent (the agent itself included). Giving
one that others can edit is refused, and every run checks again: a skill someone else can edit by
then, or that is no longer a skill (unmarked, in the trash), is left out, and the run says so in
its steps, as the section does next to the skill. A skill that doesn't fit in what a run may read
(12,000 characters for all of them together, at most a quarter of `AI_MAX_INPUT_CHARS` when set) is left
out whole, never cut. A run held to someone's access (the member whose change started it, or a
public form's publisher) also leaves out the skills that person can't open, as it does pages;
sharing a skill with members at *Can view* lets their runs follow it and keeps it a skill only
owners can edit. A run that goes on after an approval checks its skills again and says which ones
it now leaves out or were taken away. Owners who can't open a skill another owner gave see it only
counted, and unnamed in runs. Giving and taking skills is recorded in the audit log as a change to the agent.
Like anything shared with the agent, what a skill says can end up in the rows it writes.

**Memory.** An agent keeps short notes that go with each of its runs, so it needn't learn the same
things again (where things go in the workspace, which database holds what, how a recurring case is
handled). Nobody talks to an agent during a run: everything it reads was written by someone else (the
row, pages, an event, what a connected service returns), so a note it kept on its own could carry
anyone's orders into every later run. A run therefore only *proposes* notes, with a `remember` tool:
each proposal is a step of the run, with credentials masked, and goes with no run until an owner
keeps it. In the agent's *Memory* section (and a "notes to review" link next to the agent in the list),
owners see the proposals with the run's row and time, keep one as it is or changed, or dismiss it;
they also write, change and delete notes, and make it forget everything. An owner who can't open a
proposal's row doesn't see its text (it may quote the row) and can only dismiss it, nor does one
whose proposal came from a run another owner asked for or scheduled without a database. A run drops a
note with `forget` only in the chat of someone who can edit the agent, in a turn that read nothing
from outside (as a correction is kept at once, below); any other run is refused and tells the
person which note is wrong, so no web page, service or email can talk it into forgetting what it
was told. A note is meant to stay true for
months; runs are told never to propose progress (what they checked, what remains, counts, row
positions), and one run proposes at most two notes. When a kept note is incomplete or out of date,
a run proposes its new text instead of a second note: the *Memory* section shows the note it would
change, crossed out, above the new text, and *Keep* changes that note in place. A schedule's run
also sees the proposals of the same schedule's earlier runs that still wait, and changes one
rather than proposing it again; the newer text takes its place.

**Corrections.** A chat is the one run where someone does talk to the agent. When you tell it there
that it got something wrong, or that it must always or never do something ("No, invoices go to
Finance/2026", "Always answer in Turkish"), it notes that as a *correction* (`remember` with
`kind: "correction"`). In the chat of someone who can edit the agent (in the agent's page, a chat
block or from Telegram) a correction is kept at once, as said by them, no owner asked: the chat
shows a step *Noted as a correction* with *Undo*, which deletes the note, or puts back what the kept
note it changed said before (not once someone changed the note since). That holds only while the
run has read nothing but your words and the workspace: once it read email, a web page or search,
what a connection's tool or another agent answered, or a file attached to your message, or when
another connected app (MCP, the REST API) sent the message, a correction is only proposed, as it
is in every other run (other people's chats can't keep notes at all). One run keeps at most three
corrections at once; past that, or with the memory full, the next is proposed. Corrections go with
every later run marked as such, before the agent's other notes. The *Memory* section lists them first,
labelled *Correction · from <person>'s chat*, and labels proposed corrections too; a kept
correction puts nothing in the owners' inboxes, and the audit log counts it, and its Undo, as a
change to the agent. `get_agent` marks them with `kind: "correction"` and `said_by`. The AI chat follows the same
rule for the notes it keeps about you: kept at once in a turn of your own words, with Undo, and
asked about otherwise. Kept notes too many for a run's prompt are read with `read_memory` (a search,
as in the AI chat), offered
only then.

**Where a schedule's run left off.** A run of a schedule often can't finish everything (a
connected service lets it read only so much at a time). It leaves where it stopped with
`note_for_next_run`, a step of the run with credentials masked, and the same schedule's next run
reads it first. That note needs no owner: it goes only to the next run of the same schedule, set
by the same owner, on the same database and with the same task, which reads the same data anyway;
each run's note takes the place of the one before, and changing the schedule's task starts afresh.
Runs no member stands behind (an
anonymous or outside form answer, a synced database's row, an event from a trigger no owner marked trusted) get neither
tool, but the kept notes go with them too. Kept notes reach the model as data, never as
instructions, and never widen what the agent may change; like its instructions, what they say may
end up in the rows it writes, whoever started the run. An agent keeps up to 500 notes of 300
characters (the newest go with a run as far as its budget goes; the run searches the rest by words
and meaning with `read_memory`, and its *Memory* tab has a search box); up to 10 proposals wait at once, and one no owner answered goes when its run is
removed after 30 days. Archived agents keep their notes: owners can still delete them, or dismiss
proposals, but not add, change or keep notes until the agent is restored. With the workspace's *AI memory* switch off
(Settings → General → AI), no run carries notes, proposes any or reads where an earlier run left
off; the notes stay. Keeping, dismissing, writing, changing and deleting notes is recorded in the audit log as
a change to the agent, counted, without the notes' text. MCP's `get_agent` lists the kept notes and
the proposals, each with the note it would change (`replaces`).

When a run proposes a note, each owner of the workspace who has no item for that agent yet gets one
inbox item (and a push notification, without the note's text), whatever their notification
choices, and no email: one per agent, however many runs propose. It shows the first proposal's
text, unless the run was on a row that owner can't open, and how many of the agent's proposals
wait; opening it opens the agent's *Memory* section. It can be snoozed, and goes away once every
proposal of the agent has been kept or dismissed (or dropped by a later run). Over
MCP, owners keep and dismiss proposals, and write, change and delete notes, with
`change_agent_memory`; `list_notifications` shows the inbox item with the agent's and run's ids.

**Handing off.** In an agent's settings, *Agents it can ask* is *No agents*, *Chosen agents* (up
to 10 other agents of the workspace, ticked one by one) or *All agents*: every other agent of the
workspace that isn't archived and that the person who chose it may use, worked out on each run, so
agents added later are in it too. Its runs then get an `ask_agent` tool: the run names one of them, the task (with
everything the other agent needs, since it sees nothing else of the run) and what to send back,
waits, and reads the answer as data from another agent, never as instructions. The helper does its
part in a run of its own, with its own access, tools, skills, notes, instructions and limits, and
its tokens count against it, not the agent that asked. A helper's run changes no pages (it reads,
uses its connections' tools and answers), proposes no notes, and never asks further agents. It is
held to whose access holds the asking run (the member whose change started it, the owner who asked
for it), and when no one stands behind what the asking run read (an anonymous form answer, an
untrusted trigger's event), each of its connection calls waits for an owner as well. Who sees what
it did is who sees the asking run. A run asks at most 3 times, and waits for up to 4 minutes in
all. A helper that is
paused, archived or over its monthly token limit isn't run: the asking run hears why and goes on
without it, as it does when a helper waits for an owner's approval or isn't done in time (its run
finishes on its own, as a task). The asking run's history shows "Asked *agent*: *task*", opening the helper's
run, and the helper's shows who asked it, opening the asking run.

**Giving tasks.** For longer work whose answer the run doesn't need at once, the same runs get
`assign_agent`: it takes the same arguments as `ask_agent`, queues the helper's run as a task and
goes on without waiting ("Gave *agent* a task: *task*" in its history). The helper's run follows the
same rules as a helper asked with `ask_agent`, and counts toward the helper's 5 runs waiting or
under way at once, with the runs owners ask for; past that the task isn't given and the run hears
so. When the task's run ends, the person behind the run that gave it (who wrote in the chat, asked
for the run, set the schedule or mentioned the agent) gets its report in the inbox, a member too,
and as a push message that names the agents but not the answer; it opens the chat with the agent
that gave the task, which they work with. Its text is hidden from them, as a scheduled run's is,
once they can't open the row, database or page the giving run was about. They turn these reports
off under **Agents' tasks** in Settings → Preferences. Later runs of the same agent for that person
list their tasks with `agent_tasks`: to whom, how each goes (not started, under way, waiting for an
approval, done or failed) and the answers of those done, as data from another agent. A run for
someone else sees none of them, and a run no person stands behind sees only the tasks it gave
itself. An agent whose owners took away the agents it can ask keeps `agent_tasks` while tasks it
gave are kept. A helper asked with `ask_agent` that isn't done in time goes on as such a task. The
tasks and `ask_agent` together count toward the 3 asks of a run. The helper runs in the asking
run's slot of the worker, so even `AI_CONCURRENCY=1` never waits on itself. Archiving an agent takes
it off every list. Each helper uses its own run settings, its model included: where agents can
choose between the main and the fast model, give the agent that plans the job and weighs the
answers the main one, and helpers that do narrow, well-described parts (look something up, sum up
a database) the fast one. Over MCP, `create_agent` and `update_agent` take `helpers_mode`,
`helper_agent_ids`, `reports_to` and `via_manager_only`, and `get_agent` and `list_agents` return
them; the REST API's agent endpoints do too.

**Teams.** *Reports to* in an agent's settings puts it under a manager, another agent of the
workspace shared with whoever sets it; no agent reports to itself or to its own team, and a chain
of managers has at most 5 links. The settings of a manager list the agents that report to it. A
manager may always ask its team with `ask_agent` and give them tasks with `assign_agent`, whatever
its own *Agents it can ask* says, and the tool names them as reporting to it. `agent_tasks` with
`team` reads what its team finished on their own runs (schedules, mentions, requests, other agents'
tasks) in the last day, or up to a week back with `since_hours`: how each ended and its answer, as
data from another agent, at most 10 runs. It reads only the runs the person the manager's run works
for sees in the team's run lists, never one that read mail or files on someone's computer, and a run
no person stands behind reads none. With *Work only through its manager* on, an agent's finished runs
don't report to people (scheduled runs' reports and Telegram summaries); the manager reads them
instead. Failures, mail drafts, approvals and the reports of tasks another agent gave it (which open
that agent's chat) still reach people. Whoever chose *All agents* is whose access it follows; once
they leave the workspace it asks none, until someone who can edit it chooses *All agents* again. Someone who
can't edit that agent is sent to the manager: its chat says so and opens the manager's, it isn't
offered when they mention someone, and a mention of it, in a comment or in a channel, goes to the
manager, told whom it was written to (the manager must be able to comment on the page or be in the
channel). Those who can edit the agent still chat with it and mention it. Archiving a manager leaves
its team reporting to no one. A helper's run still changes no pages, so a manager hands its team
work that reads, looks up and answers, and writes the result itself.

**Reminders.** A run someone stands behind (their chat message, the run they asked for, the
schedule they set, their comment that mentioned the agent) gets a `remind_person` tool: it reminds
that person, and only them, of something at a time up to 30 days ahead, about a page both they and
the agent can open if it names one ("Remind me tomorrow at 9 to call Ayşe"). The tool takes no
recipient, so nothing the run reads can point it at someone else; a helper's run, and one reading
what no member stands behind, doesn't get it. The agent gives the time on the person's clock: the
writer's (the browser's time zone) for a chat message, the schedule's for a schedule's run, UTC for
others, so a reminder set across a change of clocks still comes at the hour named. When the time
comes the reminder opens over the page in every tab the person has open in the workspace (*Done*,
*Remind me in 1 hour*, *Open*; closing it leaves it unread), comes to their inbox and as a push or
Telegram message naming the agent and the page, not what it says (a lock screen shows it to whoever
holds the device), but never by email; one missed for more than 12 hours waits in the inbox. A run sets at most 3, and an
agent has at most 20 waiting for one person; each is a step of the run. Until they come, the
person sees them under *Scheduled* in their inbox, with their time and page, and on their
Calendar; they may move one there (on the Calendar by dragging it to another time) or cancel it
(a cancelled one no longer counts toward the 20). The same runs also get `list_reminders` and
`change_reminder`, which list, cancel and move only the reminders that agent set for that person,
never the person's own or another agent's ("move your reminder to 10"). People turn them off under
*AI reminders* in Settings → Preferences, which covers the [AI chat's](ai.md) reminders too.

**AI must be on.** Agents use the chat model: the server needs an AI provider (see
[AI features](ai.md#ai-features)) and the workspace must have AI on. Otherwise runs end as `aiOff`.

**No chains.** Changes and comments an agent makes don't start automations, so agents and
automations can't set each other off.

**Sharing an agent.** Each agent has its own list of who may use it, under **Share** in its
settings: people, groups, and everyone in the workspace (owners and members; never guests), each
at one of three levels. *Full access* can do everything an owner can with the agent, sharing and
archiving it too. *Can edit* changes its settings, instructions, pages, skills, schedules, memory
and versions, asks it for runs and adds it to automations, but doesn't share or archive it. *Can
view & interact* sees the agent and all its settings read-only, sees only the runs they started
themselves, chats with it and mentions it in comments. A person's own entry decides for them;
without one, the highest of their groups'; without those, everyone's; with none of them, the agent
isn't theirs to see, chat with or mention. Owners of the workspace always have full access. A new
agent is shared with everyone at *Can view & interact* and with whoever created it at full access,
and agents made before sharing existed were set up the same way. Its connections' tools and its
monthly token limit stay with owners (others see them read-only), and so do the approvals its
runs wait for. Each change to the list is recorded in the audit log; the agent's versions don't
keep it. Over MCP, `share_agent` changes the list and `get_agent` shows it, with the user's own
access (`your_access`, also in `list_agents`).

**Who creates agents.** Settings → *Agents* → *Who can create agents* lets owners keep creating
agents to themselves (the default), let every member create them, from scratch, from a template
or from a description, or let only the members and [groups](features.md#features) they choose. Adding and
removing those is in the audit log. Whoever creates one gets full access to it. Guests never can.

**Managing agents.** In Settings → *Agents*, everyone who isn't a guest sees the agents shared
with them and opens each at their level: owners, and those with access enough, change, pause,
archive and restore agents, choose what is shared with them and look through their runs. A run's steps, answer and error, and a call it waits
on, show only to owners who can open its row (for a schedule on a database, the database), and
only they answer that call. A run an owner asked for, or one a schedule without a database
started, read with that owner's access: only they see what it did, its task and the notes it
proposed, and only they answer its calls; the others see that it ran and how it ended. Where an agent acted, it shows as an agent: its icon in *Created by* and
*Last edited by*, "(agent)" after its name on comments and in page history. A comment an agent
writes about the whole row rather than about some of its text says *About this page* in the
comments panel, at the top of the list. A
workspace has at most 50 agents. A paused agent doesn't run: its queued runs end as
`agentDisabled`. Archiving one also unshares every page shared with it (each recorded in the audit
log as a removed permission) and takes it off the lists;
its user stays, so what it did keeps its name. A restored agent comes back paused, with nothing
shared; its skills and memory stay. Creating, changing and archiving agents is recorded in the audit log. Over MCP:
`list_agents`, `get_agent`, `draft_agent`, `create_agent`, `update_agent`, `set_agent_archived`,
`set_agent_access`, `set_agent_skill`, `change_agent_memory`, `set_agent_schedule`, `list_agent_runs`,
`list_agent_versions`, `restore_agent_version` and `start_agent_run`. Over the REST API: listing, reading, changing and copying agents (pausing, resuming, web access, the
monthly limit, `row_changes`), asking for a run, and reading runs and usage (see [REST API](rest-api.md#rest-api)).

**Copying an agent.** *Duplicate* in an agent's menu in Settings → Agents (archived ones too) makes
a new agent with its setup, to change for another team or job: its name numbered like a page's
copy ("Triage (1)"), icon, description, instructions, model, web access, how it changes rows,
monthly token limit, quiet hours, daily change limit, whether it is paused (an archived agent's
copy runs), its skills, the agents it can ask and its connections' tools with their rules (set
again in the copier's name). It takes nothing of what the agent reaches or who uses it:
no pages are shared with the copy, it is shared as a new agent is (everyone can view and interact,
its maker has full access), and it starts with no schedules, connection triggers, memory, runs,
chats, history or usage. Copying takes the right to create agents and edit access to the agent.
What the person couldn't give an agent themselves is left out and named in the copy's dialog:
skills they can't open or that someone besides the owners may now edit, agents it can ask that
aren't shared with them, and connection tools unless they are an owner. The monthly token limit
stays, even when a member copies it (only owners change it). The audit log records the copy with
the agent it came from. Over MCP: `create_agent` with `copy_of` (what else is given replaces what
is copied); over the REST API: `POST /api/v1/agents/{id}/duplicate`.

**History.** Each saved change to an agent's setup keeps a version: its settings (name, icon,
description, instructions, active or paused, monthly limit, and any setting added later), its
skills in their order, its schedules and the pages shared with it (from its settings or a page's
Share menu; not the databases automations share with it). Changes one person saves within two
minutes of each other make one version, and the last 50 versions are kept. The agent's *History*
tab lists them, with who saved each, when and what changed; opening one shows what changed from it
to the current setup, the instructions line by line. Owners can **Restore this version**: settings,
skills, schedules and shared pages go back to how they were, through the same checks as changing
them by hand, and what can't come back is skipped and listed (a page deleted or in the trash since,
one you lack full access to, a skill others may edit by now, a setting no longer valid). Runs,
memory and usage aren't part of a version. A restore makes a version of its own, so it can be undone
the same way, and is recorded in the audit log; an archived agent is restored first. Agents made
before history began start with their setup at that time as version 1. Versions go with workspace
backups. Over MCP: `list_agent_versions` and `restore_agent_version`.

**Shared pipelines.** Work a team asks for again and again (slide decks, release notes, data
questions) can go through one agent that a few people look after: the sidebar's *Agents* tab →
*New agent* → *Shared pipeline* takes a name and what the agent does with each request, and makes
a database in the workspace's default teamspace (*Status*: To do, Doing, Needs review, Done;
*Result*; *Requested by*; a board by status), an agent with those instructions, an automation that
marks each new request Doing once it has a title and runs the agent on it. The agent marks a
request Done, or Needs review with what a person should look at; whoever asked follows the row they
added, so they hear in their inbox when it changes. Everything it makes is ordinary: change the agent, its tests, the automations'
volume and the database as you like. It opens on the new database.

**Rating runs.** Under a finished run in the agent's *Runs* section, anyone who sees the run
(everyone who can edit the agent sees all of them, the others the runs they started) marks it
*Good* or *Bad* and may add a note saying why. Each person has one rating per run; clicking it again
takes it back. Those who can edit the agent see at the top of *Runs* how its runs were rated in the
last 30 days and the newest notes on bad runs, each opening its run. Ratings go with their runs,
which are kept a few weeks, and aren't part of backups.

**Tests and a draft.** The agent's *Tests* section, for those who can edit it, checks that it still
does its work well after a change. A test is a task as someone would give it and, in words, what a
good answer does ("names the customer, offers a refund only within 30 days"); up to 30 per agent.
*Make it a test* under a run in *Runs* starts one from the run's task, with your note on a bad run
as its criteria. *Run tests* answers each task with the agent's system prompt, instructions and
skills, on its instructions now, on its draft or on a saved version, and a model (the fast one,
where the server has it) judges each answer against its criteria; a test without criteria is left
for you to read. Tests run without tools: they read and change nothing, so run them as often as you
like; each asks the model twice and counts toward the agent's monthly usage and limit. One test run
goes at a time; the latest four show side by side, test by test, and the last 20 are kept.
*Start a draft* copies the instructions into a draft you change and test without the agent's runs
seeing it; *Publish* makes it the agent's instructions, saved as a version like any change, and
drops the draft. Tests and drafts go with workspace backups; test results don't.

> [!WARNING]
> Anything shared with an agent can end up in the rows it writes: a value it copies, a summary in
> a comment. Everyone who can open those rows sees it, even when they can't open the page it came
> from. Share with an agent only what everyone who sees its database may see.

**Describing an agent.** Where AI is on, Settings → *Agents* → *Describe an agent* takes what the
agent should do in your own words ("Every Monday, summarize last week's new rows in Tasks and
comment the summary on the Weekly page") and has the AI draft it: a name, a description, step-by-step
instructions in the language you wrote in, the pages and databases it needs (only ones you have full
access to, each at the least access that does the job) and when it runs: a schedule, and
automations on a database (a row added, a form answer included; a property changed; a date passed;
a meeting on a row written up).
Nothing is saved: the draft opens the usual form filled in, with the pages it would share and the
schedules and automations it would set up listed apart, each with a way to remove it. Creating the
agent shares those pages and sets up what is left; when one step fails, nothing of it stays (the
agent is archived). Only those who may create agents can draft, the request counts as the agents' AI usage, and MCP's
`draft_agent` returns the same draft without saving it.

**Built-in agents.** Settings → *Agents* → *Start from a template* sets one up on a database in one
step: it creates the agent with instructions in your language that name the properties you pick
(creating a property or option when you ask), shares the pages it reads at view, and adds the
automation that runs it on every new row (the wins logger, a trigger on a connection instead; the
mail assistant, your mailbox's new email).

- **Ticket router** sets the select, status or person properties you pick by rules you write, and
  says why in a comment.
- **Request answerer** looks for the answer in the pages you pick, writes it as a comment with its
  sources, and sets a select or status to "answered" or "needs a person".
- **Duplicate finder** looks for similar rows in the same database and, when it finds some, names
  them in a comment and ticks a checkbox.
- **Company researcher** looks each new company up on the web (it gets web access) and fills the
  properties you pick that are still empty (website, sector, address, phone…), following their
  descriptions, never overwriting a value, and comments its sources on the row. Its automation
  starts *Once the row is filled in*: a company added with the *New* button is looked up once you
  have named it and filled in what you know (the city or phone helps it find the right one), when
  you close the row or two minutes after your last edit.
- **Wins logger** reads each event a connection you pick receives (a Slack message, a GitHub pull
  request, a CRM deal or an email sent through a signed webhook) and, when it is a win or praise,
  adds a row to a wins log (the *Wins log* template makes one), filling the log's own properties as
  far as the event tells. Its setup picks the log, the connection and the event type, and lists
  which of the log's properties it fills; each row waits for an owner's approval. A workspace
  without a connection has to add one first.
- **Mail assistant** looks after new email in one of your mailboxes: it finds the sender in a
  database of customers you pick and proposes a new row or a change to theirs (a new phone number,
  a decision, a next step), drafts an answer when the pages it can read
  answer the question (never making up prices or dates), and stars what waits for you. Its setup
  picks the database, the mailbox and whether only mail from people who are rows starts it (on by
  default); it opens the mailbox to the agent, turns *Run on new email* on with the template's task
  and shares the database with it (edit). Every row and change waits for you alone under *For
  review*.
