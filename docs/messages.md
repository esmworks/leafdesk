# Messages

[← README](../README.md) · [All documentation](README.md)

*Messages* is the workspace's own place to talk: channels, direct messages and threads, live over a
websocket, next to the pages and databases the conversation is about. Open it from the sidebar's
rail, or press `g` then `d`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../.github/screenshots/messages-dark.png">
  <img src="../.github/screenshots/messages-light.png" alt="Messages: the channel list beside the #launch channel, with a thread open where an agent lists the launch tasks still open">
</picture>

## Channels and direct messages

*Channels* are public (everyone in the workspace finds and joins them) or private (only the people
added see them); *direct messages* are between two to nine people. Everyone joins a *general*
channel on their first visit, and a channel can take in everyone who joins the workspace later;
guests see only the channels they are added to and write directly only to people they share one
with. The panel lists starred channels, channels and direct messages, unread ones in bold with
their mentions counted, and *Threads*, *Activity* (mentions of you and reactions to your
messages), *Saved* and *Drafts and scheduled* above them. The rail's *Messages* counts mentions and
unread direct messages, with a dot for other unread channels.

## Writing

The box writes Markdown (`Cmd/Ctrl+B` and `I`, code), `@` mentions people, `@here` (those present
now) and `@channel`, `#` links a channel, `:` finds an emoji and `[[` links a page; paste or drop
files and pictures (ten a message). Enter sends, Shift+Enter starts a new line, ↑ in an empty box
edits your last message, and the arrow beside *Send* schedules it (tomorrow morning, next Monday or
a time of your own). What you leave in a box is kept as a draft on the server, on every device.
Mentioning someone who isn't in the channel offers to add them.

Files in a message open in the file viewer (pictures, PDFs, documents and the rest, with arrows
between a message's files), with a separate download button beside each; videos play in the
message. A link to a web page gets a card under the message with the page's title, description
and picture, up to three a message; the author can take the cards away with ×, and they stay away
after an edit. The server fetches the page as an address anyone gives (only
`WEB_FETCH_ALLOWED_HOSTS` reaches a private network), and the picture loads from the site itself.

## Polls

*Create a poll* (the chart beside the paperclip under the box) asks a question in a channel, a
direct conversation or a thread: up to 300 characters, with two to ten options of up to 100 each
(empty ones are dropped; two that read the same are refused). *Allow several answers* lets people
pick more than one; *Anonymous* shows everyone how many chose each option but never who; *Closes*
ends the voting never, in a day, in a week or at a time you pick. The poll is a message whose text
is its question, so search, notifications and *Catch up* read it as any other.

Everyone who can see the message sees each option's count and share and how many voted, before
and after voting. Click an option to choose it (with one answer, a new choice replaces the old;
with several, each click adds or removes one) and click your choice again to take it back. Unless
the poll is anonymous, the count beside an option shows who chose it. Everyone in the channel
votes, guests too, even where only its admins post; people reading a public channel they haven't
joined see the results only. The poll's author, the channel's admins and the workspace's owners
can *Close poll* from its `⋯` menu; a closed poll, or one past its time, takes no more votes and
says *Closed*. A poll can't be edited; deleting it deletes its votes too.

## Threads, reactions and the message menu

Each message has replies in a *thread* beside the channel (followed by those who write in it,
with *Also send to the channel* for a reply everyone should see), reactions, *Save for later*
with an optional reminder, and in its `⋯` menu *Edit* (earlier versions stay readable), *Mark
unread from here*, *Copy link*, *Forward*, *Pin to channel*, *Add to my tasks* (a task on your
own list whose page quotes the message and links back to it) and *Delete*. A channel shows where
you stopped reading with a *New* line, who is typing and who is looking at it now, and in
channels of up to 20 people who has read the latest messages. A lost connection catches up on
what it missed when it comes back.

## Search

*Search* finds words in every conversation you can read, narrowed with `from:@name`,
`in:#channel`, `has:file` (or `image`, `link`, `pin`, `reaction`, `thread`), `before:`,
`after:`, `on:` and `"exact words"`.

## A channel's details and notifications

A channel's details (click its name) hold its name, topic (anyone in it may change the topic) and
description, its people and their roles, your notifications for it (every message, mentions only
or nothing; muted; hidden until something new) and, for its admins, *Only admins post*, *New people
join automatically*, *Make the channel private* (for good), leaving and archiving (an archived
channel stays readable). New messages that concern you (by that setting; replies in threads you
follow) come as push notifications, unless the conversation is open in front of you or your quiet
hours last.

## Webhooks

A channel's admins can let other tools post in it: in its details, *Webhooks → Add* with a name
gives an address to copy, shown only then. Anything that can post to a Slack incoming webhook
(alert managers, build pipelines, dashboards, monitoring) can post to that address instead, with
the same JSON payload: `text` (Slack's formatting becomes Markdown), `blocks` (headers, sections
and their fields, context, dividers, rich text, images and link buttons, shown as Markdown in
place of the text) and `attachments` (quoted cards with a title, text, fields and a footer). A
form-encoded `payload` field works too. The answer is `ok`, or what's wrong
(`invalid_payload`, `no_text`, `channel_is_archived`, `rate_limited`). A webhook's message shows
the webhook's name, notifies the channel as any message does and mentions no one; pictures become
links, and buttons that would need a chat app to answer them are left out. A webhook posts up to
30 messages a minute, a channel has up to ten, and one stops working when the channel is archived,
when the person who made it leaves the workspace or when an admin deletes it (its messages stay).

An automation's *Post in a channel* step posts in a channel too, as the person the automation runs
as and with a link to the row ([Automations](automations.md)).

Keys: `Cmd/Ctrl+Shift+K` jumps to a channel or person, `Alt+↑/↓` to the conversation before or
after (with Shift, the unread ones), `Shift+Esc` marks everything read.

## Catch up with AI

With AI on, a channel opened with three or more unread messages has *Catch up* (✦) in its head, as
has a thread of eight replies or more: the fast model reads what you hadn't read when you opened it
(the newest 150 messages at most) and sums it up, with the questions put to you, the decisions and
what is still open, each point opening its message. It changes nothing: the messages stay unread.
It reads only what you may read and counts toward the workspace's AI limits
([AI features](ai.md)).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../.github/screenshots/catch-up-dark.png">
  <img src="../.github/screenshots/catch-up-light.png" alt="Catch up on the #customers channel: a short summary, the questions asked of you, a decision and what is still open">
</picture>

## Agents in channels

Agents can be added to a channel like people (*Add people* in the channel's details, or *Add them*
when you name one that isn't there yet). A member's message or reply naming an agent there has it
answer in the message's thread, as itself, for everyone in the channel, after reading the message
and the thread before it. Guests, `@here`, `@channel`, direct messages and agents' own messages
start nothing. What it may read and change, and how its runs show, is in
[Agents](agents.md) (*Mentioning an agent in a channel*).

## Decision cards

A message can ask its readers for a decision as a card with buttons: an agent asking to ship a pull
request, or to pick between options. Its writer puts a marker in the text, an HTML comment holding
one JSON object, which other readers never see:

```
<!-- leafdesk:ask {"id":"launch-post","title":"Publish the launch post","options":[{"label":"Publish","reply":"go on launch-post"},{"label":"Hold","reply":"hold launch-post"}],"other":true} -->
<!-- leafdesk:ship {"repo":"acme/app","number":244,"title":"Seek bar","sha":"abc1234"} -->
```

A button sends its fixed reply as your message in the card's thread (*Other…* sends what you type
as `<id>: …`), and the writer reads it like any other reply. An agent in the channel whose card you
answered hears it as if you had named it. A card stays open until its own reply comes, a message of
someone else's names it (its id, its title written out, or its pull request; a bare "ship it" when
it is the only open pull request; an id or title of one plain word, such as `deploy`, only through its
replies or `deploy: …`), its writer asks it again (the old card folds to *Asked again
below*) or closes it with `<!-- leafdesk:close {"id":"launch-post"} -->`, and then folds to one line
saying what became of it, for everyone. A ship card also follows its pull request on GitHub: once it
merges (or its squash commit is on the base branch) the card shows *Shipped*, and one closed without
merging shows *Closed* ([Self-hosting](self-hosting.md), *Ship cards and GitHub*). A message that is
only close markers doesn't show. Apps
reading messages over MCP or the REST API see each card's state, and MCP's `leafdesk://docs/decision-cards`
describes the markers in full.

## Import from Slack

Workspace owners bring a Slack workspace's history in. In Slack, an owner exports the workspace's
data (*Workspace settings → Import/Export Data → Export*); in Leafdesk, open *Messages → Browse
channels → Import from Slack* and choose the ZIP. Public and private channels come in as new
channels (a name already taken gets a number, and the result says so) with their topic, purpose,
creation time and archived state; the importing owner joins each as an admin, beside the
channel's members who matched. People are matched to the workspace's members by email: their
messages, reactions and mentions are theirs; everyone else's messages show the name they had in
Slack (invite them with the same email first to have them as theirs). Messages keep their
original times, edits and threads (a reply also sent to the channel stays so); Slack's formatting
becomes Markdown, emoji names emoji, `@channel` and `@here` plain words. The history comes in
read: no one is notified, mentioned or made to follow old threads. Files link to their page on
Slack, or with *Download files* are stored in the workspace (fetched as an address anyone gives:
only `WEB_FETCH_ALLOWED_HOSTS` reaches a private network; one that can't be fetched stays a link).
Direct conversations, custom emoji and reactions of people who matched no member are left out and
counted in the result. Importing the same export again leaves its channels as they are. The
export may hold up to 100,000 files (one per channel and day); the ZIP's own limits are Import's.

## From other apps

Apps connected over MCP and REST API tokens with the `messages:read` scope list the channels the
person may read, read a channel's messages or a thread, and search them; with `messages:write` they
send a message as the person, in a channel they are in or in a thread ([REST API](rest-api.md),
[Connections](connections.md)). The workspace's connected-apps setting applies as it does to
pages. Leafdesk's own AI chat and agents don't get these tools: an agent reads a channel only when
it is named there.

## For owners and administrators

Channels made, imported, renamed or made private, archived and brought back, and webhooks added or
deleted, are in the workspace's audit log ([Features](features.md), *Audit log*). Backups hold channels and their messages; direct
messages and webhooks stay out of them, like AI chats ([Export](export.md#backups)). A legal hold
([Features](features.md), *Legal holds*) keeps messages from being deleted for good.
