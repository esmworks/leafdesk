"use client";

import { Check, CircleSlash, CornerDownRight, GitMerge, GitPullRequest, MessageSquareText, Repeat2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { showToast } from "@/components/toast";
import { Button, cn } from "@/components/ui";
import { askOptions, otherReply, shipReply, type AskCard, type CardState, type DecisionCard, type ShipCard } from "@/lib/decision-cards";
import type { MessageView } from "@/lib/message-wire";
import { personName, sendMessage, useView } from "./store";

type Answer = (card: DecisionCard, reply: string) => void;

/**
 * The decision cards a message asks (lib/decision-cards.ts): an open one offers its options, and
 * each button sends its fixed reply as the reader's message in the card's thread; a done one shows
 * as one line saying what became of it. Loaded with the first message that has cards (a
 * `lazyPart` of message-item.tsx).
 */
export function DecisionCards({ m, cards, answers }: { m: MessageView; cards: DecisionCard[]; answers: boolean }) {
  const t = useTranslations("messages.cards");
  // Replies sent from here, by card, until the server's word on the card comes.
  const [sent, setSent] = useState<Record<string, true>>({});
  const answer: Answer = (card, reply) => {
    setSent((s) => ({ ...s, [card.ref]: true }));
    sendMessage({ channelId: m.channelId, threadId: m.threadId ?? m.id, body: reply }).catch(() => {
      setSent((s) => {
        const next = { ...s };
        delete next[card.ref];
        return next;
      });
      showToast({ message: t("sendFailed") });
    });
  };
  return (
    <div className="mt-1 flex w-full max-w-md flex-col gap-1.5">
      {cards.map((card) =>
        card.state.status === "open" ? (
          <OpenCard key={card.ref} card={card} answer={answer} can={answers && !sent[card.ref]} />
        ) : (
          <DoneCard key={card.ref} card={card} state={card.state} />
        ),
      )}
    </div>
  );
}

function OpenCard({ card, answer, can }: { card: DecisionCard; answer: Answer; can: boolean }) {
  return (
    <div className="rounded-lg border border-border p-3">
      <div className="flex items-start gap-2">
        {card.kind === "ship" && <GitPullRequest aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-fg-icon" />}
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium break-words text-fg">{card.title}</p>
          {card.kind === "ship" && <ShipLine card={card} />}
          {card.summary && <p className="mt-0.5 text-[13px] break-words text-fg-muted">{card.summary}</p>}
        </div>
      </div>
      {card.kind === "ship" ? <ShipButtons card={card} answer={answer} can={can} /> : <AskButtons card={card} answer={answer} can={can} />}
    </div>
  );
}

function ShipLine({ card }: { card: ShipCard }) {
  return (
    <p className="mt-0.5 text-xs text-fg-faint">
      <a href={`https://github.com/${card.repo}/pull/${card.number}`} target="_blank" rel="noopener noreferrer nofollow" className="hover:text-fg hover:underline">
        {card.ref}
      </a>
      {card.sha && <span className="tabular-nums"> · {card.sha.slice(0, 7)}</span>}
    </p>
  );
}

function ShipButtons({ card, answer, can }: { card: ShipCard; answer: Answer; can: boolean }) {
  const t = useTranslations("messages.cards");
  return (
    <div className="mt-2.5 flex flex-wrap gap-1.5">
      <Button size="sm" disabled={!can} onClick={() => answer(card, shipReply(card, true))}>
        <Check aria-hidden className="h-3.5 w-3.5" />
        {t("approve")}
      </Button>
      <Button size="sm" disabled={!can} onClick={() => answer(card, shipReply(card, false))}>
        <X aria-hidden className="h-3.5 w-3.5" />
        {t("deny")}
      </Button>
    </div>
  );
}

function AskButtons({ card, answer, can }: { card: AskCard; answer: Answer; can: boolean }) {
  const t = useTranslations("messages.cards");
  const [other, setOther] = useState<string | null>(null);
  // Without options of its own, a card offers Approve and Deny, named in the reader's language.
  const options = askOptions(card).map((o, i) => ({ ...o, label: card.options.length ? o.label : i === 0 ? t("approve") : t("deny") }));
  const sendOther = () => {
    if (!other?.trim()) return;
    answer(card, otherReply(card, other));
    setOther(null);
  };
  return (
    <>
      <div className="mt-2.5 flex flex-wrap gap-1.5">
        {options.map((o) => (
          <Button key={o.reply} size="sm" disabled={!can} onClick={() => answer(card, o.reply)}>
            {o.label}
          </Button>
        ))}
        {card.other && other === null && (
          <Button size="sm" variant="ghost" disabled={!can} onClick={() => setOther("")}>
            {t("other")}
          </Button>
        )}
      </div>
      {other !== null && (
        <form
          className="mt-2 flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            sendOther();
          }}
        >
          <input
            autoFocus
            value={other}
            onChange={(e) => setOther(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setOther(null)}
            placeholder={t("otherPlaceholder")}
            aria-label={t("otherPlaceholder")}
            maxLength={500}
            className="h-8 min-w-0 flex-1 rounded-md border border-border bg-bg px-2 text-sm text-fg outline-none placeholder:text-fg-faint focus:border-accent"
          />
          <Button size="sm" type="submit" disabled={!can || !other.trim()}>
            {t("send")}
          </Button>
        </form>
      )}
    </>
  );
}

/** What became of a card, on one line. */
function DoneCard({ card, state }: { card: DecisionCard; state: Exclude<CardState, { status: "open" }> }) {
  const t = useTranslations("messages.cards");
  const tm = useTranslations("messages");
  const s = useView();
  const who = (id: string | null) => personName(s, id, tm("someone"));
  let icon = <Check aria-hidden className="h-3.5 w-3.5 shrink-0 text-accent" />;
  let words: string;
  switch (state.status) {
    case "chosen": {
      const choice = card.kind === "ask" && !card.options.length ? (state.declined ? t("deny") : t("approve")) : state.choice;
      if (state.declined) icon = <X aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-muted" />;
      words = t("chosen", { choice, person: who(state.by) });
      break;
    }
    case "approved":
      words = t("approved", { person: who(state.by) });
      break;
    case "declined":
      icon = <X aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-muted" />;
      words = t("declined", { person: who(state.by) });
      break;
    case "answered":
      icon = <MessageSquareText aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-muted" />;
      words = t(card.kind === "ship" ? "changesRequested" : "answered", { person: who(state.by), note: state.note });
      break;
    case "replaced":
      icon = <Repeat2 aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-muted" />;
      words = state.sha ? t("superseded", { sha: state.sha.slice(0, 7) }) : t("replaced");
      break;
    case "closed":
      icon = <CornerDownRight aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-muted" />;
      words = t("closedBy", { person: who(state.by) });
      break;
    case "shipped":
      icon = <GitMerge aria-hidden className="h-3.5 w-3.5 shrink-0 text-accent" />;
      words = t("shipped");
      break;
    case "prClosed":
      icon = <CircleSlash aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-muted" />;
      words = t("prClosed");
      break;
  }
  return (
    <div className={cn("flex min-w-0 items-center gap-1.5 rounded-lg bg-bg-subtle px-2.5 py-1.5 text-xs")} title={card.summary}>
      {icon}
      <span className="min-w-0 truncate font-medium text-fg">{card.title}</span>
      <span className="min-w-0 truncate text-fg-muted">{words}</span>
    </div>
  );
}
