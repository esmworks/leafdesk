"use client";

/**
 * A conversation's messages and the question box, as the panel and the full-page chat show them.
 * Answers render as markdown with their citations (numbered links to the pages, no list of sources
 * below), under the steps taken to them
 * (searches, pages read, changes made): listed as they happen, then folded into how long it took.
 * Before the first question, a strip tucked behind the box's top edge picks a plain question or
 * research and where answers come from. In its toolbar, a menu adding files or a skill and what the chat may change (ask, auto, read
 * only) on the left, the model (where there is a choice), dictation and Send on the right; a change
 * it asks about takes the box's place until the person decides.
 * A research report can be saved as a page. Questions asked while an answer is on its way wait in a
 * strip above the box.
 * An agent's chat (agent-chat/agent-thread.tsx) is the same thread: its `ThreadChat` leaves out what
 * it doesn't have (skills, research, modes, models, Stop), whose pickers then don't show, and its
 * own items (days, runs, its queue) come through `renderItem`. Variant `box` is the smaller one in a
 * page's agent block and the agent's dialog.
 */
import {
  ArrowUp,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  ExternalLink,
  Eye,
  FilePlus,
  Hand,
  Globe,
  Crosshair,
  Lightbulb,
  ListChecks,
  Loader2,
  MessageCircle,
  MessageSquareDiff,
  Paperclip,
  Pencil,
  Plus,
  RotateCcw,
  ScrollText,
  Square,
  Telescope,
  Zap,
} from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { usePropertyTypeLabel } from "@/components/database/property-icons";
import { lazyPart } from "@/components/lazy-part";
import { BlockChanges } from "@/components/page/history-diff";
import { Button, cn, IconButton, MenuItem, Popover } from "@/components/ui";
import {
  CHAT_MODES,
  CHAT_THINKING,
  changedMemory,
  changedThings,
  makesFile,
  mailRulesOf,
  memoryPagePath,
  type ChatMode,
  type ChatOptions,
  type ChatSourceView,
  type ChatThinking,
  stripCitations,
} from "@/lib/ai-chat";
import { CHAT_FILE_ACCEPT, chatFileKind } from "@/lib/chat-attachments";
import { isPlanCard } from "@/lib/chat-plan";
import { isAutoModel } from "@/lib/model-route";
import { PROPERTY_TYPES, type PropertyType } from "@/lib/property-types";
import { caretOutsideLabels, deleteLabel, insertDictation, normalizePaste, shouldCollapsePaste, type PastePart } from "@/lib/chat-paste";
import type { VoiceNoteLimits } from "@/lib/voice-notes";
import { AnswerText } from "./answer-text";
import { AttachmentChip } from "./attachment-chip";
import { useCanRecord } from "@/components/voice/dictation";
import { chipTrigger } from "./composer-chip";
import { DictateButton, type DictationNotice } from "./dictate-button";
import { carriesFiles, composerBox, CopyAction, MessageTime, questionBox, revealed, roundButton, StepsFold } from "./message-parts";
import { SkillChip, SkillList, useSkillPicker } from "./skill-picker";
import { PageLink, reminderLabel, StepLine, undoableNote, UndoableStepLine } from "./step-line";
import { useReasoning, type ChangeDecision, type ChatMessage, type ChatSkillPick, type ChatStatus, type PendingChange, type QueuedQuestion, type Reasoning, type ThreadChat } from "./use-chat";

// Lines to the chat's questions, and the way back to its latest answer: loaded once there is a conversation.
const TurnLines = lazyPart(() => import("@/components/chat-navigation").then((m) => m.TurnLines));
const ToLatest = lazyPart(() => import("@/components/chat-navigation").then((m) => m.ToLatest));
// The cards a planning turn ends with (plan first): loaded when such an answer shows.
const PlanCardView = lazyPart(() => import("./plan-cards").then((m) => m.default));

export function ChatThread({
  chat,
  blocked,
  onSend,
  onSource,
  scope,
  starters,
  variant,
  voice,
  placeholder,
  empty: emptyText,
  header,
  above,
  renderItem,
  autoFocus = true,
}: {
  chat: ThreadChat;
  /** Why questions can't be asked now (offline, AI off), shown above the box. */
  blocked: string | null;
  /** Asks the typed question; with `again`, its question (and skill) in place of the last question and answer. */
  onSend: (again?: { question: string; skill?: ChatSkillPick }) => void;
  onSource: (source: ChatSourceView) => void;
  /** Where answers come from (ScopePicker), in the strip above the box before the first question. */
  scope?: ReactNode;
  /** Under the empty page's box: questions to start from (ChatStarters). */
  starters?: ReactNode;
  /** `box`: a chat inside something else (an agent's dialog, a page's block), as tall as it needs up to what its parent allows. */
  variant: "panel" | "page" | "box";
  /** The recording limits when questions can be dictated here, else null. */
  voice: VoiceNoteLimits | null;
  /** The box's placeholder, and what an empty conversation says, in place of the AI chat's. */
  placeholder?: string;
  empty?: ReactNode;
  /** Above the messages, in their column (an agent's name and description on its page). */
  header?: ReactNode;
  /** Above the box (a note about files on the person's computer). */
  above?: ReactNode;
  /** An agent's chat: draws a message that has an `item` (its answers, runs, days…); null leaves it to the thread. */
  renderItem?: (message: ChatMessage, index: number, last: boolean) => ReactNode | null;
  /** The box takes focus as the thread shows (not in a page's block, which would take it from the page). */
  autoFocus?: boolean;
}) {
  const t = useTranslations("ai.chat");
  // Files go in through the button, by dropping them on the box, or pasted.
  const fileInput = useRef<HTMLInputElement>(null);
  const [dropping, setDropping] = useState(false);
  const { messages, status, error, input, setInput, running, inputRef } = chat;
  // The messages' handlers stay the same from one render to the next, reading what is current
  // when called: each piece of an answer then draws only that answer again, not the conversation.
  const latest = useRef({ chat, onSend, onSource });
  latest.current = { chat, onSend, onSource };
  const handlers = useMemo(
    () => ({
      source: (source: ChatSourceView) => latest.current.onSource(source),
      /** Asks the question before the answer at `index` again. */
      retry: (index: number) => {
        const asked = latest.current.chat.messages[index - 1];
        if (asked) latest.current.onSend({ question: asked.content, skill: asked.skill });
      },
      /** Asks the question at `index` again, edited. */
      edit: (index: number, question: string) => latest.current.onSend({ question, skill: latest.current.chat.messages[index]?.skill }),
      saveReport: (index: number) => latest.current.chat.saveReport?.(index) ?? Promise.resolve(null),
      undoNote: (memoryId: string) => latest.current.chat.undoNote?.(memoryId) ?? Promise.resolve(null),
      /** A planning card's answers or go-ahead, asked as the next question. */
      reply: (text: string, plan: "first" | "run") => latest.current.chat.reply?.(text, plan),
      /** A plan's Change: back to the box. */
      focus: () => latest.current.chat.inputRef.current?.focus(),
    }),
    [],
  );
  const labels = useMemo(() => ({ stopped: t("stopped"), cutOff: t("cutOff"), thinking: t("thinking") }), [t]);
  const listRef = useRef<HTMLDivElement>(null);
  // The list as state too, for the lines and the button that follow its scrolling.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const list = useCallback((el: HTMLDivElement | null) => {
    listRef.current = el;
    setScroller(el);
  }, []);
  const page = variant === "page";
  const box = variant === "box";
  // An empty page's box stands on its own under the greeting: roomier, and lifted off the page.
  const fresh = messages.length === 0;
  const empty = page && fresh;
  // While the box holds a paste, its text is drawn behind it with the labels as chips.
  const chipsRef = useRef<HTMLDivElement>(null);
  const caretWas = useRef(0);
  const pastes = chat.pastes ?? [];
  const chips = pastes.length > 0;
  const boxText = cn("block w-full text-sm leading-normal", empty ? "min-h-[46px]" : "min-h-10");
  // The box grows with what is typed, up to its max-height, then scrolls.
  useLayoutEffect(() => {
    const box = inputRef.current;
    if (box) {
      box.style.height = "auto";
      box.style.height = `${box.scrollHeight}px`;
    }
    if (chipsRef.current && box) chipsRef.current.scrollTop = box.scrollTop;
  }, [input, inputRef, empty]);
  // The list's scrollbar takes room from its side of the messages' column; the box below takes the
  // same room, so its edges stay in line with the messages above it.
  const [gutter, setGutter] = useState({ left: 0, right: 0 });
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const measure = () => {
      const left = el.clientLeft;
      const right = el.offsetWidth - el.clientWidth - left;
      setGutter((was) => (was.left === left && was.right === right ? was : { left, right }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // Dictating a question, where the workspace can transcribe and the browser can record.
  const canRecord = useCanRecord();
  const [dictation, setDictation] = useState<DictationNotice>(null);
  const dictated = useCallback(
    (text: string) => {
      const box = inputRef.current;
      if (!box) return;
      // The box as it is now (typing may have gone on meanwhile), at the caret it keeps while the
      // button has focus.
      const next = insertDictation(box.value, text, box.selectionStart, box.selectionEnd);
      setInput(next.text);
      box.focus();
      requestAnimationFrame(() => box.setSelectionRange(next.caret, next.caret));
    },
    [inputRef, setInput],
  );
  const skills = useSkillPicker({
    workspaceId: chat.workspaceId,
    input,
    disabled: Boolean(blocked) || !chat.setSkill || Boolean(chat.skill),
    onPick: (skill) => {
      chat.setSkill?.(skill);
      setInput("");
      inputRef.current?.focus();
    },
  });

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [inputRef, autoFocus]);
  // The answers' renderer, while the conversation's messages load, and what reads an answer as it
  // comes: loaded with the first answer, it would hold back that answer's first pieces meanwhile.
  useEffect(() => {
    void AnswerText.preload();
    void import("./chat-answer");
  }, []);
  // Follow the answer as it streams, unless the person scrolled up to read; an opened conversation
  // starts at its end, and so does a question just asked.
  const shownConversation = useRef(chat.conversationId);
  const shownCount = useRef(messages.length);
  useEffect(() => {
    const el = listRef.current;
    const opened = shownConversation.current !== chat.conversationId;
    const asked = messages.length > shownCount.current && messages[messages.length - 2]?.role === "user";
    shownConversation.current = chat.conversationId;
    shownCount.current = messages.length;
    if (el && (opened || asked || el.scrollHeight - el.scrollTop - el.clientHeight < 120)) el.scrollTop = el.scrollHeight;
  }, [messages, status, chat.conversationId]);
  // An answer's text flows in a few letters a frame (smooth-text.ts), between the renders above, and
  // goes on for up to a second after its last one: while it is written, the list stays at its end as
  // it grows, if it was there (not as a step folded open grows it). The list itself shrinking or
  // growing (a change asked about takes the box's place, then gives it back) keeps it at its end too.
  const writingUntil = useRef(0);
  useEffect(() => {
    writingUntil.current = running ? Infinity : performance.now() + 1_500;
  }, [running]);
  useEffect(() => {
    const el = listRef.current;
    const content = el?.firstElementChild;
    if (!el || !content) return;
    let atEnd = true;
    const onScroll = () => (atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 120);
    let height = el.clientHeight;
    const observer = new ResizeObserver(() => {
      const resized = el.clientHeight !== height;
      height = el.clientHeight;
      if (atEnd && (resized || performance.now() < writingUntil.current)) el.scrollTop = el.scrollHeight;
    });
    el.addEventListener("scroll", onScroll, { passive: true });
    observer.observe(el);
    observer.observe(content);
    return () => {
      el.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, []);

  // Scrolled down, the list fades out at its top instead of cutting a line in half there (the layer
  // after it). An attribute, not state: scrolling never draws the conversation again.
  useEffect(() => {
    if (!scroller) return;
    const mark = () => scroller.toggleAttribute("data-scrolled", scroller.scrollTop > 0);
    mark();
    scroller.addEventListener("scroll", mark, { passive: true });
    return () => scroller.removeEventListener("scroll", mark);
  }, [scroller]);

  const hasFiles = chat.files.length > 0;
  const models = chat.options?.models ?? [];
  const takesFile = (file: File) => (chat.takesFile ? chat.takesFile(file) : chatFileKind(file.type, file.name) !== null);
  // A question waits for its files to be uploaded.
  const uploading = chat.files.some((f) => f.uploading) || Boolean(chat.sending);
  const send = () => {
    if (blocked) return;
    setDictation(null);
    onSend();
  };
  // A finger needs more room than the pointer they are sized for.
  const round = cn(roundButton, empty ? "h-7 w-7" : "h-[26px] w-[26px]", "pointer-coarse:h-9 pointer-coarse:w-9");
  // Send and Stop are filled; Send is faded while there is nothing to send.
  const filled = cn(round, "bg-fg text-bg enabled:hover:opacity-85 disabled:opacity-35");
  // The last question can be answered again, or edited, unless its answer changed things (that
  // would make them twice).
  const last = messages[messages.length - 1];
  const askAgain =
    chat.askAgain ??
    (!running &&
      !blocked &&
      chat.conversationId !== null &&
      messages.length >= 2 &&
      last.role === "assistant" &&
      !last.steps?.some(changedThings));
  const editIndex = !askAgain ? -1 : chat.editKey !== undefined ? messages.findIndex((m) => m.key === chat.editKey) : messages.length - 2;

  const turns = page
    ? messages.flatMap((m, i) => (m.role === "user" ? [{ id: m.key, question: m.content, answer: messages[i + 1]?.content ?? "" }] : []))
    : [];

  return (
    <>
      <div className={cn("relative flex min-h-0 flex-col", box ? "shrink" : "flex-1")}>
        <div
          ref={list}
          className={cn(
            // A scrollbar's room is kept from the start, so the column doesn't shift when the answers fill the page.
            "peer min-h-0 overflow-y-auto font-sans [scrollbar-gutter:stable]",
            // In a box, the list is as tall as its messages until the box's parent stops it.
            box ? "shrink" : "flex-1",
            page ? "px-4 py-6 md:px-8" : box ? "px-3 py-3" : "px-4 py-3",
            // An empty page puts the greeting and the question box together a little above the middle.
            empty && "flex flex-col justify-end pb-6",
          )}
          aria-live="polite"
        >
          {/* Room for the boxes beside the conversation on a wide page (chat-page.tsx). */}
          <div className={cn(page && "pe-(--side-pad)")}>
            <div className={cn(page && "mx-auto w-full max-w-3xl")}>
              {header}
              {messages.length === 0 ? (
                emptyText ? (
                  <div className="py-6 text-sm text-fg-muted">{emptyText}</div>
                ) : page ? (
                  <div className="space-y-2 text-center">
                    <h2 className="font-display text-2xl tracking-tight">{t("greeting")}</h2>
                    <p className="mx-auto max-w-md text-sm text-fg-muted">{t("intro")}</p>
                  </div>
                ) : (
                  <p className="py-6 text-sm text-fg-muted">{t("intro")}</p>
                )
              ) : (
                <ol className={cn(page ? "space-y-6" : "space-y-4")}>
                  {messages.map((m, i) => (
                    <li key={m.key} data-turn={m.role === "user" && m.item === undefined ? m.key : undefined}>
                      {(m.item !== undefined && renderItem?.(m, i, i === messages.length - 1)) ||
                        (m.role === "user" ? (
                        <Question message={m} index={i} page={page} onEdit={i === editIndex ? handlers.edit : undefined} />
                      ) : (
                        <Answer
                          message={m}
                          index={i}
                          status={i === messages.length - 1 ? status : null}
                          waiting={i === messages.length - 1 && chat.pending !== null}
                          reasoning={chat.reasoning}
                          last={i === messages.length - 1}
                          onRetry={askAgain && i === messages.length - 1 ? handlers.retry : undefined}
                          onSource={handlers.source}
                          onUndoNote={chat.undoNote ? handlers.undoNote : undefined}
                          onSaveReport={m.research && chat.conversationId ? handlers.saveReport : undefined}
                          onReply={chat.reply ? handlers.reply : undefined}
                          onChange={handlers.focus}
                          workspaceId={chat.workspaceId}
                          labels={labels}
                        />
                      ))}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>
        </div>
        {/* A layer in the list's color, not a mask, which would fade its scrollbar too: it stops at the scrollbar's room. */}
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-s-0 end-2.5 top-0 bg-linear-to-b from-bg opacity-0 transition-opacity peer-data-scrolled:opacity-100",
            page ? "h-6" : "h-4",
          )}
        />
        {turns.length >= 3 && (
          <div className="absolute inset-y-0 start-0 hidden items-center ps-2 md:flex">
            <TurnLines scroller={scroller} turns={turns} />
          </div>
        )}
      </div>

      <div
        // The list's padding plus its scrollbar's room on each side (measured above).
        className={cn(
          "shrink-0 pr-[calc(1rem+var(--gutter-r))] pl-[calc(1rem+var(--gutter-l))]",
          page
            ? "pb-4 md:pr-[calc(2rem+var(--gutter-r))] md:pl-[calc(2rem+var(--gutter-l))]"
            : box
              ? "pr-[calc(0.75rem+var(--gutter-r))] pb-3 pl-[calc(0.75rem+var(--gutter-l))]"
              : "pt-1 pb-3",
        )}
        style={{ "--gutter-l": `${gutter.left}px`, "--gutter-r": `${gutter.right}px` } as React.CSSProperties}
      >
        <div className={cn(page && "pe-(--side-pad)")}>
          <div className={cn("relative", page && "mx-auto w-full max-w-3xl")}>
            {messages.length > 0 && <ToLatest scroller={scroller} className="absolute -top-12 left-1/2 z-10 -translate-x-1/2" />}
            {blocked && (
              <p role="status" className="mb-2 text-sm text-fg-muted">
                {blocked}
              </p>
            )}
            {error && (
              <p role="alert" className="mb-2 text-sm text-danger">
                {error}
              </p>
            )}
            {dictation && (
              <p role={dictation.error ? "alert" : "status"} className={cn("mb-2 text-sm", dictation.error ? "text-danger" : "text-fg-muted")}>
                {dictation.message}
              </p>
            )}
            {above}
            {!chat.pending && <QueueStrip queued={chat.queued} onClear={chat.clearQueue} />}
            {chat.pending ? (
              <ChangePrompt pending={chat.pending} always={chat.options?.autoChanges !== false} onDecide={(d) => void chat.decide(d)} onSource={onSource} />
            ) : (
              <div className={cn("rounded-2xl", empty && "shadow-[0_1px_3px_rgb(16_24_40/0.05),0_10px_30px_rgb(16_24_40/0.08)] dark:shadow-[0_1px_3px_rgb(0_0_0/0.28),0_10px_30px_rgb(0_0_0/0.32)]")}>
                {/* Before the first question, a strip above the box, its lower edge tucked behind it: what kind of
                    question, and where answers come from; both stay as picked for the conversation. Below the page in
                    the dark, the box above it; narrow, its choices drop their icons. */}
                {fresh && chat.setResearch && (
                  <div className="@container -mb-3.5 flex items-center gap-2 rounded-t-2xl bg-bg-subtle px-2.5 pt-2 pb-6 dark:bg-black/25">
                    <KindTabs research={Boolean(chat.research)} onChange={chat.setResearch} />
                    <span className="flex-1" />
                    {scope}
                  </div>
                )}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    send();
                  }}
                  onDragOver={(e) => {
                    if (blocked || !carriesFiles(e)) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "copy";
                    setDropping(true);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false);
                  }}
                  onDrop={(e) => {
                    if (!carriesFiles(e)) return;
                    e.preventDefault();
                    setDropping(false);
                    if (!blocked) void chat.attachFiles(Array.from(e.dataTransfer.files));
                  }}
                  className={cn(composerBox(dropping), empty ? "gap-4 px-4 pt-3.5 pb-3" : "gap-2.5 px-3.5 pt-3 pb-2.5")}
                >
                  {dropping && (
                    <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-[inherit] bg-bg/90 text-sm text-fg-muted">
                      {t("files.drop")}
                    </div>
                  )}
                  <SkillList picker={skills} />
                  {chat.skill && (
                    <SkillChip
                      skill={chat.skill}
                      onRemove={() => {
                        chat.setSkill?.(null);
                        inputRef.current?.focus();
                      }}
                    />
                  )}
                  {hasFiles && (
                    <div className="flex flex-wrap gap-1.5">
                      {chat.files.map((f) => (
                        <AttachmentChip key={f.id} file={f} onRemove={() => chat.removeFile(f.id)} />
                      ))}
                    </div>
                  )}
                  <div className="relative">
                    {chips && <PasteChips text={input} pastes={pastes} boxRef={chipsRef} className={boxText} />}
                    <textarea
                      ref={inputRef}
                      value={input}
                      onChange={(e) => setInput(e.target.value)}
                      onScroll={(e) => {
                        if (chipsRef.current) chipsRef.current.scrollTop = e.currentTarget.scrollTop;
                      }}
                      // A label is one piece: the caret steps over it.
                      onSelect={(e) => {
                        const box = e.currentTarget;
                        if (box.selectionStart !== box.selectionEnd) return;
                        const at = caretOutsideLabels(pastes, box.selectionStart, caretWas.current);
                        if (at !== box.selectionStart) box.setSelectionRange(at, at);
                        caretWas.current = at;
                      }}
                      // A long paste goes in as a label (the text itself is sent in its place).
                      onPaste={(e) => {
                        // A copied file or image is attached, not pasted as its name.
                        const pasted = Array.from(e.clipboardData.files).filter(takesFile);
                        if (pasted.length) {
                          e.preventDefault();
                          void chat.attachFiles(pasted);
                          return;
                        }
                        const raw = e.clipboardData.getData("text/plain");
                        if (!raw || !chat.pasteInput || !shouldCollapsePaste(raw)) return;
                        e.preventDefault();
                        const box = e.currentTarget;
                        const caret = chat.pasteInput(normalizePaste(raw), box.selectionStart, box.selectionEnd);
                        requestAnimationFrame(() => box.setSelectionRange(caret, caret));
                      }}
                      onKeyDown={(e) => {
                        if (skills.onKeyDown(e)) {
                          e.preventDefault();
                          return;
                        }
                        // Backspace in the empty box takes off the picked skill.
                        if (e.key === "Backspace" && !input && chat.skill) {
                          e.preventDefault();
                          chat.setSkill?.(null);
                          return;
                        }
                        // …and Backspace or Delete next to a label takes all of it.
                        const box = e.currentTarget;
                        if ((e.key === "Backspace" || e.key === "Delete") && box.selectionStart === box.selectionEnd) {
                          const cut = deleteLabel({ text: input, pastes }, box.selectionStart, e.key);
                          if (cut) {
                            e.preventDefault();
                            setInput(cut.text);
                            caretWas.current = cut.caret;
                            requestAnimationFrame(() => box.setSelectionRange(cut.caret, cut.caret));
                            return;
                          }
                        }
                        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          send();
                        }
                      }}
                      rows={1}
                      maxLength={chat.maxLength}
                      disabled={Boolean(blocked)}
                      placeholder={placeholder ?? (running ? t("placeholderBusy") : chat.research ? t("research.placeholder") : t("placeholder"))}
                      aria-label={placeholder ?? t("placeholder")}
                      className={cn(
                        boxText,
                        "relative resize-none bg-transparent outline-none placeholder:text-fg-faint disabled:opacity-60",
                        empty ? "max-h-[220px]" : "max-h-[180px]",
                        chips && "text-transparent caret-fg selection:bg-accent/25 selection:text-transparent",
                      )}
                    />
                  </div>
                  {/* The highlighted skill, for screen readers: the list itself is under the mouse. */}
                  {skills.open && skills.shown.length > 0 && (
                    <span className="sr-only" aria-live="polite">
                      {skills.shown[Math.min(skills.active, skills.shown.length - 1)]?.title}
                    </span>
                  )}
                  {/* What goes in with the question and what the chat may change on the left; the model, dictation and Send on the right. */}
                  {/* A container: on a narrow box (a phone, the panel) the chips keep only what tells them apart, so the model's name fits. */}
                  {/* While dictating there, the model and thinking chips give the recording their room. */}
                  <div className={cn("group/composer @container flex min-w-0 items-center max-sm:gap-1.5", empty ? "gap-3" : "gap-2")}>
                    {/* Files, and a skill where the chat takes one; files alone without. */}
                    {chat.setSkill ? (
                      <AddMenu
                        className={cn(round, "border border-border text-fg hover:bg-bg-hover disabled:opacity-40 disabled:hover:bg-transparent")}
                        disabled={Boolean(blocked)}
                        skillPicked={Boolean(chat.skill)}
                        onAttach={() => fileInput.current?.click()}
                        onSkill={() => {
                          if (!input) setInput("/");
                          inputRef.current?.focus();
                        }}
                      />
                    ) : (
                      <button
                        type="button"
                        aria-label={t("files.attach")}
                        title={t("files.attach")}
                        className={cn(round, "border border-border text-fg hover:bg-bg-hover disabled:opacity-40 disabled:hover:bg-transparent")}
                        disabled={Boolean(blocked)}
                        onClick={() => fileInput.current?.click()}
                      >
                        <Paperclip className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <input
                      ref={fileInput}
                      type="file"
                      accept={chat.fileAccept ?? CHAT_FILE_ACCEPT}
                      multiple
                      hidden
                      onChange={(e) => {
                        const picked = Array.from(e.currentTarget.files ?? []);
                        e.currentTarget.value = "";
                        if (picked.length) void chat.attachFiles(picked);
                      }}
                    />
                    {chat.setPlanFirst && !chat.research && <PlanToggle on={Boolean(chat.planFirst)} onChange={chat.setPlanFirst} />}
                    {chat.mode && chat.setMode && chat.setAsSuggestions && (
                      <ModePicker
                        modes={chat.options?.autoChanges === false ? CHAT_MODES.filter((m) => m !== "auto") : CHAT_MODES}
                        mode={chat.mode}
                        onChange={chat.setMode}
                        research={Boolean(chat.research)}
                        asSuggestions={Boolean(chat.asSuggestions)}
                        onSuggestions={chat.setAsSuggestions}
                      />
                    )}
                    <span className="flex-1" />
                    {models.length > 1 && chat.setModel && <ModelPicker models={models} model={chat.model ?? models[0].id} onChange={chat.setModel} />}
                    {!chat.research && chat.thinking && chat.setThinking && (models.find((m) => m.id === chat.model) ?? models[0])?.thinks && (
                      <ThinkingPicker thinking={chat.thinking} onChange={chat.setThinking} />
                    )}
                    {voice && canRecord && (
                      <DictateButton workspaceId={chat.workspaceId} limits={voice} disabled={Boolean(blocked)} onText={dictated} onNotice={setDictation} />
                    )}
                    {/* While an answer is on its way, Send becomes Stop, and a typed question can be queued beside it. */}
                    {running && chat.stop ? (
                      <div className="flex items-center gap-1.5">
                        {(input.trim() || hasFiles) && (
                          <button
                            type="submit"
                            aria-label={t("queue.add")}
                            title={t("queue.add")}
                            className={cn(round, "border border-border text-fg-muted hover:bg-bg-hover hover:text-fg disabled:opacity-40")}
                            disabled={Boolean(blocked) || uploading || skills.open}
                          >
                            <ArrowUp className="h-3.5 w-3.5" strokeWidth={2.25} />
                          </button>
                        )}
                        <button type="button" aria-label={t("stop")} title={t("stop")} className={filled} onClick={chat.stop}>
                          <Square className="h-2.5 w-2.5 fill-current" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="submit"
                        aria-label={t("send")}
                        title={t("send")}
                        className={filled}
                        disabled={Boolean(blocked) || uploading || (!input.trim() && !hasFiles) || skills.open}
                      >
                        <ArrowUp className="h-3.5 w-3.5" strokeWidth={2.25} />
                      </button>
                    )}
                  </div>
                </form>
              </div>
            )}
            {empty && starters}
          </div>
        </div>
      </div>
      {empty && <div className="flex-[1.4]" aria-hidden />}
    </>
  );
}

/**
 * The chat box's text, drawn behind the box (whose own text is clear) with each paste's label as a
 * chip; its brackets stay in place, unseen, as the chip's padding, so the text lines up.
 */
function PasteChips({ text, pastes, boxRef, className }: { text: string; pastes: PastePart[]; boxRef: RefObject<HTMLDivElement | null>; className: string }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const paste of pastes) {
    parts.push(text.slice(at, paste.start));
    const bracketed = paste.label.startsWith("[") && paste.label.endsWith("]");
    parts.push(
      <span key={paste.start} className="rounded-md bg-bg-active text-fg-muted">
        {bracketed ? (
          <>
            <span className="text-transparent">[</span>
            {paste.label.slice(1, -1)}
            <span className="text-transparent">]</span>
          </>
        ) : (
          paste.label
        )}
      </span>,
    );
    at = paste.end;
  }
  // A last empty line takes room in the box too.
  parts.push(`${text.slice(at)} `);
  return (
    <div ref={boxRef} aria-hidden className={cn(className, "pointer-events-none absolute inset-0 overflow-hidden break-words whitespace-pre-wrap")}>
      {parts}
    </div>
  );
}

type Labels = { stopped: string; cutOff: string; thinking: string };

/** Memoized, as Question is: while an answer is written, only it draws again. */
const Answer = memo(function Answer({
  message,
  index,
  status,
  waiting,
  reasoning,
  last,
  onRetry,
  onSource,
  onUndoNote,
  onSaveReport,
  onReply,
  onChange,
  workspaceId,
  labels,
}: {
  message: ChatMessage;
  /** Where it is in the conversation, for the handlers below. */
  index: number;
  status: ChatStatus | null;
  /** A change it wants to make waits for the person. */
  waiting: boolean;
  reasoning: Reasoning;
  /** The conversation's latest answer: its actions show without hovering. */
  last: boolean;
  /** Answers its question again, when it may be. */
  onRetry?: (index: number) => void;
  onSource: (source: ChatSourceView) => void;
  /** Undoes a note a step kept, changed or dropped at once: null when it was, else why not. */
  onUndoNote?: (memoryId: string) => Promise<string | null>;
  /** A research report: saves it as a page, giving its id (null when it couldn't). */
  onSaveReport?: (index: number) => Promise<string | null>;
  /** A planning card's answers or go-ahead, asked as the next question (not in an agent's chat). */
  onReply?: (text: string, plan: "first" | "run") => void;
  /** A plan's Change: back to the box. */
  onChange: () => void;
  workspaceId: string;
  labels: Labels;
}) {
  const t = useTranslations("ai.chat.actions");
  const tResearch = useTranslations("ai.chat.research");
  const [saving, setSaving] = useState(false);
  const [savedPage, setSavedPage] = useState<string | null>(null);
  const tMemory = useTranslations("ai.memory");
  // Kept across renders: a new one would redraw the answer's citation buttons as new elements.
  const byNumber = useMemo(() => new Map((message.sources ?? []).map((s) => [s.n, s])), [message.sources]);
  const done = status === null && !waiting && (message.content.trim() !== "" || message.ms !== undefined);
  // What a planning turn ended with (plan first): drawn as a card, in place of its text.
  const card = message.steps?.find(isPlanCard);
  return (
    <div className="group/answer font-sans text-sm leading-normal">
      {message.steps ? (
        <Steps message={message} status={status} waiting={waiting} reasoning={reasoning} onSource={onSource} onUndoNote={status === null ? onUndoNote : undefined} />
      ) : (
        // Answers kept from before steps were.
        status === "thinking" &&
        !message.content && (
          <p className="flex items-center gap-1.5 text-fg-muted">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            <span className="truncate">{labels.thinking}</span>
          </p>
        )
      )}
      {message.content && !card && <AnswerText text={message.content} sources={byNumber} onSource={onSource} writing={status !== null} />}
      {card && <PlanCardView card={card} live={last && done && !message.note} onReply={onReply} onChange={onChange} />}
      {message.note && <p className="mt-1 text-xs text-fg-muted">{message.note === "stopped" ? labels.stopped : labels.cutOff}</p>}
      {/* Notes kept or dropped show even with the steps folded: the person should know. */}
      {done && message.steps?.some(changedMemory) && (
        <Link href={memoryPagePath(workspaceId)} className="-ms-1 mt-1.5 flex w-fit items-center gap-1.5 rounded px-1 py-0.5 text-xs text-fg-muted hover:bg-bg-hover hover:text-fg">
          <Brain className="h-3.5 w-3.5 shrink-0" />
          {tMemory("updated")}
        </Link>
      )}
      {done && (
        <div className={cn("mt-1.5 -ms-1 flex items-center gap-0.5", !last && revealed)}>
          {message.content.trim() && <CopyAction text={stripCitations(message.content).trim()} />}
          {onSaveReport && message.content.trim() && !message.note && (
            savedPage ? (
              <a href={`/w/${workspaceId}/p/${savedPage}`} className="flex h-7 items-center gap-1 rounded px-1.5 text-xs text-fg-muted hover:bg-bg-hover hover:text-fg">
                <ExternalLink className="h-3.5 w-3.5" />
                {tResearch("openPage")}
              </a>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  setSaving(true);
                  setSavedPage(await onSaveReport(index));
                  setSaving(false);
                }}
                className="flex h-7 items-center gap-1 rounded px-1.5 text-xs text-fg-muted hover:bg-bg-hover hover:text-fg disabled:opacity-60"
              >
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FilePlus className="h-3.5 w-3.5" />}
                {tResearch("save")}
              </button>
            )
          )}
          {onRetry && (
            <IconButton label={t("retry")} className="h-7 w-7" onClick={() => onRetry(index)}>
              <RotateCcw className="h-3.5 w-3.5" />
            </IconButton>
          )}
          {message.at && <MessageTime at={message.at} />}
        </div>
      )}
    </div>
  );
});

/** A question: its text, and on hover when it was asked, editing (the last one) and copying. */
const Question = memo(function Question({
  message,
  index,
  page,
  onEdit,
}: {
  message: ChatMessage;
  index: number;
  page: boolean;
  onEdit?: (index: number, question: string) => void;
}) {
  const t = useTranslations("ai.chat");
  const tSkills = useTranslations("skills.chat");
  const tc = useTranslations("common");
  const [draft, setDraft] = useState<string | null>(null);

  if (draft !== null && onEdit) {
    const submit = () => {
      if (!draft.trim()) return;
      setDraft(null);
      onEdit(index, draft.trim());
    };
    return (
      <div className={cn("rounded-lg border border-accent bg-bg px-3 py-2", page ? "ms-auto w-full max-w-[80%]" : "ms-8")}>
        <textarea
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              setDraft(null);
            }
            else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          rows={Math.min(6, Math.max(1, draft.split("\n").length))}
          aria-label={t("actions.edit")}
          className="block w-full resize-none bg-transparent text-sm outline-none"
        />
        <div className="mt-1.5 flex justify-end gap-1">
          <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
            {t("actions.cancel")}
          </Button>
          <Button size="sm" variant="primary" disabled={!draft.trim()} onClick={submit}>
            {t("send")}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="group/question">
      {message.research && (
        <p className={cn("mb-1 flex items-center gap-1.5 text-xs text-fg-muted", page ? "justify-end" : "ms-8")}>
          <Telescope className="h-3.5 w-3.5 shrink-0" />
          <span>{t("research.asked")}</span>
        </p>
      )}
      {message.plan && (
        <p className={cn("mb-1 flex items-center gap-1.5 text-xs text-fg-muted", page ? "justify-end" : "ms-8")}>
          <ListChecks className="h-3.5 w-3.5 shrink-0" />
          <span>{t(message.plan === "run" ? "plan.runAsked" : "plan.asked")}</span>
        </p>
      )}
      {message.scope && (
        <p className={cn("mb-1 flex items-center gap-1.5 text-xs text-fg-muted", page ? "justify-end" : "ms-8")}>
          <Crosshair className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 truncate">
            {message.scope.title === null
              ? t(`scopeAsked.${message.scope.kind}Unknown`)
              : t(`scopeAsked.${message.scope.kind}`, { title: message.scope.title || tc("untitled") })}
          </span>
        </p>
      )}
      {message.skill && (
        <p className={cn("mb-1 flex items-center gap-1.5 text-xs text-fg-muted", page ? "justify-end" : "ms-8")}>
          <ScrollText className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 truncate">{tSkills("used", { title: message.skill.title || tc("untitled") })}</span>
        </p>
      )}
      {message.attachments && message.attachments.length > 0 && (
        <div className={cn("mb-1 flex flex-wrap gap-1.5", page ? "justify-end" : "ms-8")}>
          {message.attachments.map((f) => (
            <AttachmentChip key={f.id} file={f} />
          ))}
        </div>
      )}
      {message.content && <div className={questionBox(page)}>{message.content}</div>}
      <div className={cn("mt-1 flex items-center justify-end gap-0.5", revealed)}>
        {message.at && <MessageTime at={message.at} />}
        {onEdit && (
          <IconButton label={t("actions.edit")} className="h-7 w-7" onClick={() => setDraft(message.content)}>
            <Pencil className="h-3.5 w-3.5" />
          </IconButton>
        )}
        <CopyAction text={message.content} />
      </div>
    </div>
  );
});

/** The steps an answer took, and while it's written, what it waits on or its thinking. */
function Steps({
  message,
  status,
  waiting,
  reasoning,
  onSource,
  onUndoNote,
}: {
  message: ChatMessage;
  status: ChatStatus | null;
  waiting: boolean;
  reasoning: Reasoning;
  onSource: (source: ChatSourceView) => void;
  onUndoNote?: (memoryId: string) => Promise<string | null>;
}) {
  const t = useTranslations("ai.chat");
  // The cards of plan first are drawn under the answer.
  const shown = (message.steps ?? []).filter((s) => !isPlanCard(s));
  if (status === null && !waiting && shown.length === 0 && message.steps?.some(isPlanCard)) return null;
  return (
    <StepsFold live={status !== null} ms={message.ms} startedAt={message.startedAt}>
      {shown.map((step, i) => (
        <li key={i} className="flex min-w-0 items-start gap-1.5">
          {onUndoNote && undoableNote(step) ? (
            <UndoableStepLine step={step} onSource={onSource} onUndo={() => onUndoNote(step.memoryId)} />
          ) : (
            <StepLine step={step} onSource={onSource} />
          )}
        </li>
      ))}
      {waiting ? (
        <li className="flex items-center gap-1.5 text-fg">
          <Hand className="h-3.5 w-3.5 shrink-0" />
          <span>{t("approval.waiting")}</span>
        </li>
      ) : (
        status === "thinking" && <Thinking reasoning={reasoning} />
      )}
    </StepsFold>
  );
}

/** The last line of the model's thinking (its newest words), for the line saying it thinks. */
function thoughtSummary(text: string): string {
  const last = text.replace(/\r\n?/g, "\n").split("\n").reverse().find((l) => l.trim())?.trim() ?? "";
  return last.length > 120 ? `…${last.slice(-119)}` : last;
}

/**
 * The model at work on a turn: "Thinking…" and, when it shows its thinking, the newest line of it;
 * the whole thinking opens from there. It goes once the answer starts or a step is taken.
 */
function Thinking({ reasoning }: { reasoning: Reasoning }) {
  const t = useTranslations("ai.chat");
  const [open, setOpen] = useState(false);
  const text = useReasoning(reasoning).trim();
  const body = useRef<HTMLDivElement>(null);
  // The newest of it stays in view while it streams.
  useEffect(() => {
    if (open && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [open, text]);
  if (!text) {
    return (
      <li className="flex items-center gap-1.5">
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
        <span>{t("thinking")}</span>
      </li>
    );
  }
  return (
    <li className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="-ms-1 flex w-full min-w-0 items-center gap-1.5 rounded px-1 text-start hover:bg-bg-hover hover:text-fg"
      >
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
        <span className="shrink-0">{open ? t("thinking") : t("thinking").replace(/(…|\.\.\.)$/, "")}</span>
        {!open && (
          <>
            <span className="shrink-0 text-fg-faint">·</span>
            <span className="min-w-0 truncate text-fg-faint">{thoughtSummary(text)}</span>
          </>
        )}
        <ChevronRight className={cn("h-3.5 w-3.5 shrink-0 transition-transform", open ? "rotate-90" : "rtl:rotate-180")} />
      </button>
      {open && (
        <div ref={body} className="mt-1 max-h-60 overflow-y-auto border-s border-border ps-3 text-xs leading-relaxed whitespace-pre-wrap text-fg-muted">
          {text}
        </div>
      )}
    </li>
  );
}

/** The questions waiting for the answer on its way: how many, the first of them, and clearing them. */
function QueueStrip({ queued, onClear }: { queued: QueuedQuestion[]; onClear: () => void }) {
  const t = useTranslations("ai.chat.queue");
  if (!queued.length) return null;
  const first = queued[0].question;
  return (
    <div role="status" className="mb-2 flex items-center gap-2 rounded-lg border border-border bg-bg-subtle px-3 py-1.5 text-xs">
      <Clock className="h-3.5 w-3.5 shrink-0 text-fg-muted" />
      <span className="shrink-0 text-fg-muted">{t("count", { count: queued.length })}</span>
      <span className="min-w-0 flex-1 truncate" title={first}>
        {first}
      </span>
      <button type="button" onClick={onClear} className="shrink-0 rounded px-1.5 py-0.5 text-fg-muted hover:bg-bg-hover hover:text-fg">
        {t("clear")}
      </button>
    </div>
  );
}

const MODE_ICONS = { ask: Hand, auto: Zap, read: Eye } as const;

/** Above the box: a question answered from the workspace, or research that ends in a report. */
function KindTabs({ research, onChange }: { research: boolean; onChange: (research: boolean) => void }) {
  const t = useTranslations("ai.chat.kind");
  const tResearch = useTranslations("ai.chat.research");
  const tabs = [
    { on: !research, value: false, Icon: MessageCircle, label: t("chat"), hint: t("chatHint") },
    { on: research, value: true, Icon: Telescope, label: tResearch("toggle"), hint: tResearch("toggleHint") },
  ];
  return (
    <div role="group" aria-label={t("label")} className="flex items-center gap-0.5">
      {tabs.map(({ on, value, Icon, label, hint }) => (
        <button
          key={label}
          type="button"
          aria-pressed={on}
          title={hint}
          onClick={() => onChange(value)}
          className={cn(
            "flex h-[26px] items-center gap-1.5 rounded-[7px] px-[7px] text-[13px] transition-colors",
            on ? "bg-bg text-fg shadow-[0_0_0_1px_var(--color-border)]" : "text-fg-muted hover:bg-bg-hover hover:text-fg",
          )}
        >
          <Icon className="hidden h-3.5 w-3.5 @sm:block" />
          {label}
        </button>
      ))}
    </div>
  );
}

/** What can go in with a question: files, and a skill. */
function AddMenu({
  className,
  disabled,
  skillPicked,
  onAttach,
  onSkill,
}: {
  className: string;
  disabled: boolean;
  skillPicked: boolean;
  onAttach: () => void;
  onSkill: () => void;
}) {
  const t = useTranslations("ai.chat");
  const tSkills = useTranslations("skills.chat");
  return (
    <Popover
      side="top"
      className="w-72"
      trigger={({ open, toggle }) => (
        <button
          type="button"
          onClick={toggle}
          disabled={disabled}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={t("add")}
          title={t("add")}
          className={className}
        >
          <Plus className="h-3.5 w-3.5" strokeWidth={2.25} />
        </button>
      )}
    >
      {(close) => (
        <div role="menu" aria-label={t("add")}>
          <MenuItem
            icon={<Paperclip className="h-4 w-4 shrink-0 self-start mt-0.5" />}
            onClick={() => {
              close();
              onAttach();
            }}
          >
            <span className="flex min-w-0 flex-1 flex-col">
              {t("files.attach")}
              <span className="text-xs whitespace-normal text-fg-muted">{t("files.attachHint")}</span>
            </span>
          </MenuItem>
          <MenuItem
            icon={<ScrollText className="h-4 w-4 shrink-0 self-start mt-0.5" />}
            disabled={skillPicked}
            onClick={() => {
              close();
              onSkill();
            }}
          >
            <span className="flex min-w-0 flex-1 flex-col">
              {tSkills("pick")}
              <span className="text-xs whitespace-normal text-fg-muted">{tSkills("pickHint")}</span>
            </span>
          </MenuItem>
        </div>
      )}
    </Popover>
  );
}

/** Plan first: the next questions read, then end with questions or a plan to approve (ai-chat-plan.ts). */
function PlanToggle({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const t = useTranslations("ai.chat.plan");
  return (
    <button
      type="button"
      aria-pressed={on}
      title={t("toggleHint")}
      onClick={() => onChange(!on)}
      className={cn(chipTrigger, "shrink-0 whitespace-nowrap", on ? "bg-bg-active" : "text-fg-muted")}
    >
      <ListChecks className="h-3.5 w-3.5 shrink-0 @max-sm:hidden" />
      {t("toggle")}
    </button>
  );
}

/** What the chat may change, under the question box. */
function ModePicker({
  modes,
  mode,
  onChange,
  research,
  asSuggestions,
  onSuggestions,
}: {
  /** The modes offered: without `auto` while the workspace has changing without asking off. */
  modes: readonly ChatMode[];
  mode: ChatMode;
  onChange: (mode: ChatMode) => void;
  research: boolean;
  /** What it writes in page bodies goes in as suggested edits (lib/ai-suggestions). */
  asSuggestions: boolean;
  onSuggestions: (on: boolean) => void;
}) {
  const t = useTranslations("ai.chat.mode");
  const tResearch = useTranslations("ai.chat.research");
  const Icon = MODE_ICONS[mode];
  // Research only reads, whatever the mode.
  if (research) {
    return (
      <span title={tResearch("readOnly")} className="flex h-[26px] shrink-0 items-center gap-1.5 px-[7px] text-[13px] text-fg-muted">
        <Eye className="h-3.5 w-3.5" />
        <span>{t("read")}</span>
      </span>
    );
  }
  return (
    <Popover
      side="top"
      className="w-64"
      // What the chat may change is read in full; the model's name gives way first.
      wrapperClassName="shrink-0"
      trigger={({ open, toggle }) => (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={`${t("label")}: ${t(mode)}`}
          title={t(`${mode}Hint`)}
          className={chipTrigger}
        >
          <Icon className="h-3.5 w-3.5 shrink-0 @max-sm:hidden" />
          <span className="whitespace-nowrap">{t(mode)}</span>
          <ChevronDown className="h-3 w-3 shrink-0" />
        </button>
      )}
    >
      {(close) => (
        <div role="menu" aria-label={t("label")}>
          <p className="px-2 pt-1 pb-1.5 text-xs font-medium text-fg-muted">{t("label")}</p>
          {modes.map((m) => {
            const ItemIcon = MODE_ICONS[m];
            return (
              <MenuItem
                key={m}
                active={m === mode}
                icon={<ItemIcon className="h-4 w-4 shrink-0 self-start mt-0.5" />}
                onClick={() => {
                  onChange(m);
                  close();
                }}
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-center justify-between gap-2">
                    {t(m)}
                    {m === mode && <Check className="h-3.5 w-3.5 text-fg-muted" />}
                  </span>
                  <span className="text-xs text-fg-muted">{t(`${m}Hint`)}</span>
                </span>
              </MenuItem>
            );
          })}
          <MenuItem
            pressed={asSuggestions}
            icon={<MessageSquareDiff className="h-4 w-4 shrink-0 self-start mt-0.5" />}
            onClick={() => {
              onSuggestions(!asSuggestions);
              close();
            }}
          >
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex items-center justify-between gap-2">
                {t("asSuggestions")}
                {asSuggestions && <Check className="h-3.5 w-3.5 text-fg-muted" />}
              </span>
              <span className="text-xs text-fg-muted">{t("asSuggestionsHint")}</span>
            </span>
          </MenuItem>
        </div>
      )}
    </Popover>
  );
}

/** The model questions go to, where the workspace's AI offers more than one. */
function ModelPicker({ models, model, onChange }: { models: ChatOptions["models"]; model: string; onChange: (model: string) => void }) {
  const t = useTranslations("ai.chat.model");
  const nameOf = (m: { id: string; name: string }) => (isAutoModel(m.id) ? t("auto") : m.name);
  const name = nameOf(models.find((m) => m.id === model) ?? { id: model, name: model });
  return (
    <Popover
      side="top"
      className="w-64"
      // The wrapper lets the chip shrink, so a long name is cut short instead of pushing Send out of the box.
      wrapperClassName="min-w-0 @max-sm:group-has-[[data-recording]]/composer:hidden"
      trigger={({ open, toggle }) => (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={`${t("label")}: ${name}`}
          title={t("hint")}
          className={cn(chipTrigger, "max-w-44")}
        >
          <Cpu className="h-3.5 w-3.5 shrink-0 @max-sm:hidden" />
          <span className="min-w-0 truncate">{name}</span>
          <ChevronDown className="h-3 w-3 shrink-0" />
        </button>
      )}
    >
      {(close) => (
        <div role="menu" aria-label={t("label")}>
          <p className="px-2 pt-1 pb-1.5 text-xs font-medium text-fg-muted">{t("label")}</p>
          {models.map((m) => (
            <MenuItem
              key={m.id}
              active={m.id === model}
              onClick={() => {
                onChange(m.id);
                close();
              }}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate">{nameOf(m)}</span>
                  {m.id === model && <Check className="h-3.5 w-3.5 shrink-0 text-fg-muted" />}
                </span>
                {/* The id is what AI_CHAT_MODELS and the provider's console call it. */}
                {isAutoModel(m.id) ? <span className="text-xs text-fg-muted">{t("autoHint")}</span> : m.name !== m.id && <span className="truncate text-xs text-fg-faint">{m.id}</span>}
                {!isAutoModel(m.id) && m.images && <span className="text-xs text-fg-muted">{t("images")}</span>}
              </span>
            </MenuItem>
          ))}
        </div>
      )}
    </Popover>
  );
}

/** How much the model thinks, where it thinks (research thinks as it does, so it isn't shown then). */
function ThinkingPicker({ thinking, onChange }: { thinking: ChatThinking; onChange: (thinking: ChatThinking) => void }) {
  const t = useTranslations("ai.chat.thinkingLevel");
  return (
    // At the box's right edge, beside Send: the menu opens toward the left.
    <Popover
      side="top"
      align="end"
      className="w-64"
      wrapperClassName="min-w-0 @max-sm:group-has-[[data-recording]]/composer:hidden"
      trigger={({ open, toggle }) => (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={`${t("label")}: ${t(thinking)}`}
          title={t("hint")}
          className={chipTrigger}
        >
          <Lightbulb className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 truncate @max-sm:hidden">{t(thinking)}</span>
          <ChevronDown className="h-3 w-3 shrink-0 @max-sm:hidden" />
        </button>
      )}
    >
      {(close) => (
        <div role="menu" aria-label={t("label")}>
          <p className="px-2 pt-1 pb-1.5 text-xs font-medium text-fg-muted">{t("label")}</p>
          {CHAT_THINKING.map((level) => (
            <MenuItem
              key={level}
              active={level === thinking}
              onClick={() => {
                onChange(level);
                close();
              }}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex items-center justify-between gap-2">
                  <span>{t(level)}</span>
                  {level === thinking && <Check className="h-3.5 w-3.5 shrink-0 text-fg-muted" />}
                </span>
                {/* MenuItem keeps its line on one row; the hint wraps. */}
                <span className="text-xs whitespace-normal text-fg-muted">{t(`${level}Hint`)}</span>
              </span>
            </MenuItem>
          ))}
        </div>
      )}
    </Popover>
  );
}

const DECISIONS: ChangeDecision[] = ["approve", "always", "decline"];
/**
 * A note about the person, a call to a connection's tool that changes something and a web call
 * are asked about each time: no "don't ask again" (it would turn on Auto, which doesn't cover them).
 */
const EACH_TIME_DECISIONS: ChangeDecision[] = ["approve", "decline"];
const isMemory = (action: PendingChange["action"]) => action.action === "remember" || action.action === "forget";

/**
 * A change the model asks to make, in the box's place: what, where, the values and text it sets,
 * and the choices (1, 2, 3 on the keyboard; Escape says no).
 */
/** A rule's sender as the person reads it: an address, or @domain for everyone there. */
const senderShown = (sender: string) => (sender.includes("@") ? sender : `@${sender}`);

function ChangePrompt({
  pending,
  always,
  onDecide,
  onSource,
}: {
  pending: PendingChange;
  /** "Don't ask again" may be offered: the workspace lets the chat change things without asking. */
  always: boolean;
  onDecide: (decision: ChangeDecision) => void;
  onSource: (source: ChatSourceView) => void;
}) {
  const t = useTranslations("ai.chat.approval");
  const locale = useLocale();
  const typeLabel = usePropertyTypeLabel();
  const first = useRef<HTMLButtonElement>(null);
  const { action } = pending;
  const comment = action.action === "addComment";
  const memory = isMemory(action);
  // A reminder for the person: its text, and when, on their clock (one of theirs cancelled or moved too).
  const reminder = action.action === "remind" || action.action === "cancelReminder" || action.action === "moveReminder";
  // A call to a connection's tool or to one of Leafdesk's further tools: shown as what it is given.
  const call = action.action === "connection" || action.action === "tool";
  // A web call: the address or the words, exactly as they would leave the workspace.
  const web = action.action === "readWeb" || action.action === "searchWeb";
  // A mail draft: shown whole, every recipient and all of its text, as it would be saved.
  const draft = action.action === "draftMail";
  // What is asked about every time (a note, a reminder, a web call, a connection's or a further
  // tool's call, a mail draft) comes marked `eachTime` (server/assistant/chat-dispatch.ts).
  const decisions = action.eachTime || !always ? EACH_TIME_DECISIONS : DECISIONS;
  // A note for all the person's workspaces, the workspace or a teamspace says where it goes.
  const layer = memory ? action.memoryLayer : undefined;
  // Threads of the person's mail to sort: what is done to them, how many, the first subjects.
  const sort = action.mailSort;
  // One folder rule is shown field by field; several as a list, approved together.
  const rules = mailRulesOf(action);
  const rule = rules.length === 1 ? rules[0] : null;
  const question =
    action.action === "connection"
      ? t("question.connection", { connection: action.connection?.name ?? "" })
      : sort
        ? t("question.sortMail", { did: sort.did, folder: action.title ?? "" })
        : rule
          ? t("question.mailRule", { folder: rule.folder })
          : action.mailRule
            ? t("question.mailRules", { count: rules.length })
      : layer
        ? t(`memoryLayer.${action.action === "forget" ? "forget" : "remember"}.${layer.layer}`, { place: layer.place ?? "" })
        : t(`question.${action.action}`);
  useEffect(() => {
    first.current?.focus();
  }, [pending.id]);

  return (
    <div
      role="group"
      aria-label={question}
      className="rounded-lg border border-accent bg-bg p-3 text-sm shadow-sm"
      onKeyDown={(e) => {
        const chosen = e.key === "Escape" ? "decline" : decisions[Number(e.key) - 1];
        if (!chosen || e.metaKey || e.ctrlKey || e.altKey) return;
        e.preventDefault();
        onDecide(chosen);
      }}
    >
      <p className="font-medium">{question}</p>
      <div className="mt-1.5 space-y-1">
        {action.title && comment && (
          <p className="border-s-2 border-border ps-2 text-xs break-words text-fg-muted">“{action.title}”</p>
        )}
        {action.title && web && <p className="rounded bg-bg-subtle px-2 py-1 font-mono text-xs break-all whitespace-pre-wrap text-fg">{action.title}</p>}
        {action.title && !comment && !web && !sort && !action.mailRule && (
          <p className="font-medium break-words text-fg">
            {memory || reminder ? (
              `“${action.title}”`
            ) : call ? (
              action.title
            ) : action.previousTitle !== undefined ? (
              <>
                <span className="text-fg-muted line-through decoration-fg-faint">{action.previousTitle || t("empty")}</span> → {action.title}
              </>
            ) : (
              action.title
            )}
          </p>
        )}
        <p className="flex min-w-0 items-center gap-1 text-xs text-fg-muted">
          {layer ? (
            t(`memoryLayer.hint.${layer.layer}`, { place: layer.place ?? "" })
          ) : memory ? (
            t("memoryHint")
          ) : reminder ? (
            action.action === "moveReminder" ? (
              t("moveReminderHint", { was: reminderLabel(action.reminderWas ?? "", locale), when: reminderLabel(action.content ?? "", locale) })
            ) : (
              t(action.action === "cancelReminder" ? "cancelReminderHint" : "remindHint", { when: reminderLabel(action.content ?? "", locale) })
            )
          ) : call ? (
            action.action === "tool" ? t("toolHint") : t("connectionHint", { connection: action.connection?.name ?? "" })
          ) : web ? (
            t(action.action === "readWeb" ? "readWebHint" : "searchWebHint")
          ) : draft ? (
            t("draftMailHint")
          ) : rule ? (
            t(rule.makesFolder ? "mailRuleNewFolder" : "mailRuleHint", { folder: rule.folder })
          ) : action.mailRule ? (
            t("mailRulesHint")
          ) : sort ? (
            sort.makesFolder ? (
              t("sortMailNewFolder", { count: sort.threads, folder: action.title ?? "" })
            ) : (
              t("sortMailHint", { count: sort.threads })
            )
          ) : action.target ? (
            <>
              {t(action.action === "updateRow" ? "row" : action.action === "editPage" || makesFile(action.action) || comment ? "page" : "in")}
              <PageLink page={action.target} onSource={onSource} />
            </>
          ) : (
            t("topLevel")
          )}
        </p>
        {action.mail && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-2 text-xs">
            {(
              [
                ["mailFrom", [action.mail.from]],
                ["mailTo", action.mail.to],
                ["mailCc", action.mail.cc],
              ] as const
            ).map(([label, addresses]) =>
              addresses.length ? (
                <Fragment key={label}>
                  <dt className="text-fg-muted">{t(label)}</dt>
                  <dd className="min-w-0 break-all">{addresses.join(", ")}</dd>
                </Fragment>
              ) : null,
            )}
          </dl>
        )}
        {rule && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-2 text-xs">
            {(
              [
                ["mailRuleFrom", rule.sender ? senderShown(rule.sender) : null],
                ["mailRuleSubject", rule.subject],
                ["mailRuleMailbox", action.mailRule?.mailbox],
              ] as const
            ).map(([label, value]) =>
              value ? (
                <Fragment key={label}>
                  <dt className="text-fg-muted">{t(label)}</dt>
                  <dd className="min-w-0 break-all">{value}</dd>
                </Fragment>
              ) : null,
            )}
            {rule.markRead && <dd className="col-span-2 text-fg-muted">{t("mailRuleRead")}</dd>}
          </dl>
        )}
        {action.mailRule && !rule && (
          <>
            <ul className="max-h-64 space-y-0.5 overflow-y-auto text-xs">
              {rules.map((r, i) => (
                <li key={i} className="flex min-w-0 items-baseline gap-1.5">
                  <span className="min-w-0 truncate">{[r.sender ? senderShown(r.sender) : "", r.subject ? `“${r.subject}”` : ""].filter(Boolean).join(" · ")}</span>
                  <span className="shrink-0 text-fg-muted">→</span>
                  <span className="shrink-0 font-medium">{r.folder}</span>
                  {(r.makesFolder || r.markRead) && (
                    <span className="shrink-0 text-fg-muted">
                      {[r.makesFolder ? t("mailRuleNew") : "", r.markRead ? t("mailRuleMarkRead") : ""].filter(Boolean).join(" · ")}
                    </span>
                  )}
                </li>
              ))}
            </ul>
            <p className="text-xs text-fg-muted">
              {t("mailRuleMailbox")} <span className="text-fg">{action.mailRule.mailbox}</span>
            </p>
          </>
        )}
        {sort && (
          <ul className="space-y-0.5 text-xs">
            {sort.subjects.map((subject, i) => (
              <li key={i} className="truncate">
                {subject}
              </li>
            ))}
            {sort.threads > sort.subjects.length && <li className="text-fg-muted">{t("sortMailMore", { count: sort.threads - sort.subjects.length })}</li>}
          </ul>
        )}
        {action.source && <p className="text-xs break-words text-fg-muted">{t("fileSource", { name: action.source })}</p>}
        {action.letterhead && <p className="text-xs break-words text-fg-muted">{t("letterhead", { name: action.letterhead })}</p>}
        {action.fromFile && <p className="text-xs text-fg-muted">{t("fromFile", { rows: action.fromFile.rows, name: action.fromFile.name })}</p>}
        {action.properties && action.properties.length > 0 && (
          <ul className="space-y-0.5 text-xs">
            {action.properties.map((p, i) => (
              <li key={i} className="break-words">
                {p.name && <span className="text-fg-muted">{p.name}: </span>}
                {p.type === "title" ? t("titleColumn") : PROPERTY_TYPES.includes(p.type as PropertyType) ? typeLabel(p.type as PropertyType) : p.type}
                {p.options && p.options.length > 0 && <span className="text-fg-muted"> · {p.options.join(", ")}</span>}
              </li>
            ))}
          </ul>
        )}
        {action.changes.length > 0 && !action.properties && (
          <ul className="space-y-0.5 text-xs">
            {action.changes.map((c, i) => (
              <li key={i} className="break-words">
                <span className="text-fg-muted">{c.property}:</span>{" "}
                {c.before !== undefined && (
                  <>
                    <span className="text-fg-muted line-through decoration-fg-faint">{c.before || t("empty")}</span> →{" "}
                  </>
                )}
                {c.value || <span className="text-fg-muted">{t("cleared")}</span>}
              </li>
            ))}
          </ul>
        )}
        {action.content &&
          !reminder &&
          (call ? (
            <pre className="max-h-40 overflow-auto rounded bg-bg-subtle px-2 py-1 text-xs break-all whitespace-pre-wrap text-fg-muted">{action.content}</pre>
          ) : draft ? (
            <p className="max-h-60 overflow-y-auto rounded bg-bg-subtle px-2 py-1 text-xs break-words whitespace-pre-wrap text-fg">{action.content}</p>
          ) : (
            <p className="line-clamp-4 rounded bg-bg-subtle px-2 py-1 text-xs whitespace-pre-wrap text-fg-muted">{action.content}</p>
          ))}
        {action.publicForm && (
          <p className="flex items-center gap-1.5 text-xs text-fg-muted">
            <Globe className="h-3.5 w-3.5 shrink-0" />
            {t(`publicForm.${action.publicForm}`)}
          </p>
        )}
        {action.diff && action.diff.length > 0 && (
          <div className="max-h-64 space-y-0.5 overflow-y-auto rounded bg-bg-subtle px-1 py-1 text-xs">
            <BlockChanges changes={action.diff} compact />
          </div>
        )}
      </div>
      {action.eachTimeReason && <p className="mt-1.5 text-xs text-fg-muted">{t(`eachTime.${action.eachTimeReason}`)}</p>}
      <div className="mt-2.5 flex flex-col gap-px">
        {decisions.map((d, i) => (
          <button
            key={d}
            ref={i === 0 ? first : undefined}
            type="button"
            onClick={() => onDecide(d)}
            className="flex items-center gap-2 rounded-md px-2 py-1.5 text-start outline-none hover:bg-bg-hover focus-visible:bg-bg-hover"
          >
            <span className="w-3 shrink-0 text-xs text-fg-faint tabular-nums">{i + 1}</span>
            <span className={cn(d === "decline" && "text-fg-muted")}>{t(d === "always" && action.eachTimeReason ? "alwaysAlike" : d)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

