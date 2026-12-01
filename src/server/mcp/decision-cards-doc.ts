import { CARD_LIMITS } from "@/lib/decision-cards";

/** The docs topic `decision-cards`: how a message asks people for a decision (lib/decision-cards.ts). */
export const DECISION_CARDS_DOC = `# Decision cards

A team message can ask the people reading it for a decision. Put a marker in its text, an HTML comment holding one JSON object on one line; the Messages page draws it as a card with buttons, and a button sends a fixed reply as the person's message in the card's thread (the card message's own thread, or the thread it is in). Read that reply with read_messages and act on it. Other clients hide the comment, so keep a readable question in the text too.

## Ask: approve, or pick an option

<!-- leafdesk:ask {"id":"launch-post","title":"Publish the launch post","summary":"It's ready on staging.","options":[{"label":"Publish","reply":"go on launch-post","primary":true},{"label":"Hold","reply":"hold launch-post"}],"other":true} -->

- id: a short name replies use (the title when left out). title: what is decided. summary: one sentence.
- options: up to ${CARD_LIMITS.options} of {label, reply, primary}. reply is the exact message a tap sends (default "<label> on <id>"). Without options the card offers Approve ("go on <id>") and Deny ("no on <id>").
- other: true adds a free answer, sent as "<id>: <what they wrote>".

## Ship: approve a pull request

<!-- leafdesk:ship {"repo":"acme/app","number":244,"title":"Seek bar","sha":"abc1234","summary":"Adds a seek bar to the player."} -->

- The pull request as repo and number, pr ("acme/app#244") or url (its GitHub link). sha: the head commit asked about, 7 to 40 hex characters.
- Approve sends "ship it on acme/app#244", Deny "no on acme/app#244". Approved isn't merged: check the head is still sha before merging. The card shows Shipped by itself once the pull request merges.

## When a card is done

A card stays open until its own reply comes, a message of someone else names it (its id, its title written out, or its pull request; an id of one plain word only through its replies or "<id>: …", so give ids a hyphen), you ask it again (same id or pull request: the old card shows Replaced) or you close it in a later message with <!-- leafdesk:close {"id":"launch-post"} --> (or {"repo","number"}). read_messages shows each card's state under cards. At most ${CARD_LIMITS.cards} cards a message; a marker that isn't valid JSON or misses what it needs is skipped. Markers inside code blocks are examples, not cards.`;
