import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Annotation, Compartment, EditorState, Facet, Prec, type Range, StateEffect, StateField, Transaction } from "@codemirror/state";
import {
  Decoration, type DecorationSet, EditorView, keymap, lineNumbers,
  highlightActiveLine, drawSelection, highlightSpecialChars, ViewPlugin, type ViewUpdate, WidgetType
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching, defaultHighlightStyle, foldGutter, foldKeymap,
  indentOnInput, syntaxHighlighting
} from "@codemirror/language";
import {
  acceptCompletion, autocompletion, closeBrackets, closeBracketsKeymap, closeCompletion, completionKeymap, type CompletionContext
} from "@codemirror/autocomplete";
import { getSearchQuery, openSearchPanel, search, searchKeymap, searchPanelOpen } from "@codemirror/search";
import { getCM, Vim, vim } from "@replit/codemirror-vim";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import * as Y from "yjs";
import type { Awareness } from "y-protocols/awareness";
import type { Comment, LatexCompletionIndex } from "./types";
import { editorChineseFontStack, editorFontStack, type EditorPreferences } from "./editorPreferences";
import { countSearchMatches, searchQuerySignature } from "./editorSearch";
import { bibtexCompletionSource, bibtexLanguage, createBibtexEditorExtensions, latexLanguage, localizedBibtexMessages } from "./latexLanguage";
import { supportsLatexMathHover } from "./latexMath";
import { latexMathHover } from "./mathHover";
import { latexAutoPairInput, latexSkippedBracePair } from "./latexAutoPairs";
import { latexFold } from "./latexFolding";
import { latexCompletions, latexWordCompletions } from "./latexCompletions";
import { createAiLatexCompletionSource } from "./aiLatexCompletion";
import { createWordMeaningInfoProvider } from "./wordMeaning";
import { findLatexReferences, type LatexReference } from "../shared/latexReferences";
import type { CollaborationViewport } from "./collaboration";
import type { SpellCheckIssue } from "./spellCheck";
import { locateSuggestion } from "../shared/suggestion";
import { suggestionPieces } from "./suggestionDiff";
export type { SpellCheckIssue } from "./spellCheck";

interface Props {
  projectId: string;
  value: string;
  filePath: string;
  readOnly: boolean;
  comments: Comment[];
  focusComment: Comment | null;
  preferences: EditorPreferences;
  nativeSpellCheck: boolean;
  completionIndex: LatexCompletionIndex | null;
  spellCheckIssues: SpellCheckIssue[];
  spellCheckJump: SpellCheckJump | null;
  jumpTo: { line: number; column: number; nonce: number; viewport?: CollaborationViewport } | null;
  searchRequest: number;
  collaboration?: { text: Y.Text; awareness: Awareness; undoManager?: Y.UndoManager };
  onChange: (value: string) => void;
  onSelection: (selectedText: string, startOffset: number, endOffset: number) => void;
  onCommentClick: (commentId: string) => void;
  onSpellCheckReplace: (issue: SpellCheckIssue, replacement: string) => void;
  onSpellCheckIgnore: (issue: SpellCheckIssue) => void | Promise<void>;
  onReferenceNavigate: (reference: LatexReference) => void;
  onCursor: (line: number, column: number, offset: number) => void;
  onSyncToPdf?: (line: number, column: number) => void;
  onViewport: (viewport: CollaborationViewport | null) => void;
  /** Suggested edits of the selected comment thread, shown inline as a diff. */
  suggestions?: InlineSuggestion[];
  onSuggestionAction?: (suggestion: InlineSuggestion, action: "accept" | "reject" | "hide") => void;
}

export interface InlineSuggestion {
  commentId: string;
  replyId: string;
  original: string;
  replacement: string;
  /** Source offset near which the passage is expected (the comment anchor). */
  hint: number;
  canDecide: boolean;
}

interface SpellSuggestionMenu {
  issue: SpellCheckIssue;
  left: number;
  top: number;
}

export interface SpellCheckJump {
  from: number;
  to: number;
  nonce: number;
}

interface CommentMark {
  id: string;
  from: number;
  to: number;
  resolved: boolean;
  orphaned: boolean;
}

const setCommentMarks = StateEffect.define<CommentMark[]>();
const externalDocumentUpdate = Annotation.define<boolean>();

interface VimHistoryCommands {
  undo: () => boolean;
  redo: () => boolean;
}

const noVimHistoryCommands: VimHistoryCommands = { undo: () => false, redo: () => false };
const vimHistoryCommands = Facet.define<VimHistoryCommands, VimHistoryCommands>({
  combine: (values) => values.at(-1) ?? noVimHistoryCommands
});

Vim.defineAction("texliteUndo", (cm) => {
  if (!cm.cm6.state.facet(vimHistoryCommands).undo()) cm.execCommand("undo");
});
Vim.defineAction("texliteRedo", (cm) => {
  if (!cm.cm6.state.facet(vimHistoryCommands).redo()) cm.execCommand("redo");
});
Vim.mapCommand("u", "action", "texliteUndo", {}, { context: "normal" });
Vim.mapCommand("<C-r>", "action", "texliteRedo", {}, { context: "normal" });

const commentMarks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    let mapped = value.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (effect.is(setCommentMarks)) mapped = buildCommentDecorations(effect.value, transaction.state.doc.length);
    }
    return mapped;
  },
  provide: (field) => EditorView.decorations.from(field)
});

const setInlineSuggestions = StateEffect.define<InlineSuggestion[]>();
const inlineSuggestionField = StateField.define<{ items: InlineSuggestion[]; decorations: DecorationSet }>({
  create: () => ({ items: [], decorations: Decoration.none }),
  update(value, transaction) {
    let items = value.items;
    let rebuild = false;
    for (const effect of transaction.effects) {
      if (effect.is(setInlineSuggestions)) {
        items = effect.value;
        rebuild = true;
      }
    }
    // The passage is found by its text, so re-locate it after any edit; once
    // someone changes the passage itself, the suggestion disappears here.
    if (transaction.docChanged && items.length) rebuild = true;
    if (!rebuild) return value;
    return { items, decorations: buildSuggestionDecorations(items, transaction.state.doc.toString()) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations)
});

const setSpellCheckIssues = StateEffect.define<SpellCheckIssue[]>();
const spellCheckIssueMarks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    let mapped = value.map(transaction.changes);
    if (transaction.docChanged) mapped = Decoration.none;
    for (const effect of transaction.effects) {
      if (effect.is(setSpellCheckIssues)) mapped = buildSpellCheckIssueDecorations(effect.value, transaction.state.doc.length);
    }
    return mapped;
  },
  provide: (field) => EditorView.decorations.from(field)
});

const setActiveSpellCheckIssue = StateEffect.define<{ from: number; to: number } | null>();
const activeSpellCheckMark = Decoration.mark({ class: "cm-spell-error-active" });
const activeSpellCheckIssueMarks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    let mapped = value.map(transaction.changes);
    if (transaction.docChanged) mapped = Decoration.none;
    for (const effect of transaction.effects) {
      if (!effect.is(setActiveSpellCheckIssue)) continue;
      const issue = effect.value;
      mapped = issue && issue.to > issue.from
        ? Decoration.set([activeSpellCheckMark.range(issue.from, issue.to)])
        : Decoration.none;
    }
    return mapped;
  },
  provide: (field) => EditorView.decorations.from(field)
});

interface ReferenceNavigationSettings {
  enabled: boolean;
  title: (reference: LatexReference) => string;
}

const noReferenceNavigation: ReferenceNavigationSettings = {
  enabled: false,
  title: () => ""
};

const referenceNavigationSettings = Facet.define<ReferenceNavigationSettings, ReferenceNavigationSettings>({
  combine: (values) => values.at(-1) ?? noReferenceNavigation
});

/**
 * Decorate only the visible editor region. The scanner still starts at the
 * document prefix so literal environments retain their state; Ctrl/Cmd-click
 * performs the authoritative project-wide target lookup.
 */
const latexReferenceMarks = ViewPlugin.fromClass(class {
  decorations: DecorationSet;

  constructor(private readonly view: EditorView) {
    this.decorations = buildReferenceDecorations(view);
  }

  update(update: ViewUpdate): void {
    if (update.docChanged || update.viewportChanged
      || update.startState.facet(referenceNavigationSettings) !== update.state.facet(referenceNavigationSettings)) {
      this.decorations = buildReferenceDecorations(this.view);
    }
  }
}, {
  decorations: (plugin) => plugin.decorations
});

function buildReferenceDecorations(view: EditorView): DecorationSet {
  const settings = view.state.facet(referenceNavigationSettings);
  if (!settings.enabled || view.state.doc.length === 0) return Decoration.none;
  const windows = referenceScanWindows(view);
  // Scan from the start of the document through the visible region. A
  // verbatim-like environment can start far above the viewport, so scanning
  // each visible slice independently would incorrectly decorate its contents.
  // We still emit decorations only in the small visible windows below.
  const scanTo = windows.reduce((maximum, window) => Math.max(maximum, window.to), 0);
  const source = view.state.sliceDoc(0, scanTo);
  const ranges: Range<Decoration>[] = [];
  const seen = new Set<string>();
  for (const reference of findLatexReferences(source)) {
    const from = reference.from;
    const to = reference.to;
    if (!windows.some((window) => from >= window.from && to <= window.to)) continue;
    const signature = [reference.kind, reference.key, String(from), String(to)].join(":");
    if (seen.has(signature) || to <= from) continue;
    seen.add(signature);
    ranges.push(Decoration.mark({
      class: reference.kind === "citation" ? "cm-latex-citation-key" : "cm-latex-label-key",
      attributes: {
        title: settings.title(reference),
        spellcheck: "false",
        "data-latex-reference-kind": reference.kind,
        "data-latex-reference-key": reference.key,
        "data-latex-reference-from": String(from),
        "data-latex-reference-to": String(to),
        "data-latex-reference-command": reference.command
      }
    }).range(from, to));
  }
  return ranges.length ? Decoration.set(ranges, true) : Decoration.none;
}

function referenceScanWindows(view: EditorView): Array<{ from: number; to: number }> {
  const document = view.state.doc;
  const context = 1_024;
  const raw = (view.visibleRanges.length ? view.visibleRanges : [{ from: 0, to: document.length }])
    .map((range) => {
      const fromOffset = Math.max(0, range.from - context);
      const toOffset = Math.min(document.length, range.to + context);
      const from = document.lineAt(fromOffset).from;
      const to = document.lineAt(Math.max(fromOffset, Math.max(0, toOffset - 1))).to;
      return { from, to };
    })
    .sort((left, right) => left.from - right.from);
  const merged: Array<{ from: number; to: number }> = [];
  for (const range of raw) {
    const previous = merged.at(-1);
    if (previous && range.from <= previous.to) previous.to = Math.max(previous.to, range.to);
    else merged.push(range);
  }
  return merged;
}

function referenceFromElement(element: EventTarget | null): LatexReference | null {
  if (!(element instanceof HTMLElement)) return null;
  const target = element.closest<HTMLElement>("[data-latex-reference-kind][data-latex-reference-key]");
  const kind = target?.dataset.latexReferenceKind;
  const key = target?.dataset.latexReferenceKey;
  if ((kind !== "citation" && kind !== "label") || !key) return null;
  return {
    kind,
    key,
    from: Number(target.dataset.latexReferenceFrom) || 0,
    to: Number(target.dataset.latexReferenceTo) || 0,
    command: target.dataset.latexReferenceCommand ?? ""
  };
}

function editorViewport(editor: EditorView): CollaborationViewport {
  const document = editor.state.doc;
  const visible = editor.visibleRanges;
  const firstPosition = Math.max(0, Math.min(document.length, visible[0]?.from ?? 0));
  const lastPosition = Math.max(firstPosition, Math.min(document.length, visible.at(-1)?.to ?? firstPosition));
  const scroller = editor.scrollDOM;
  const maximumScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const firstLine = document.lineAt(firstPosition).number;
  const lastLine = document.lineAt(lastPosition).number;
  return {
    firstLine,
    lastLine: Math.max(firstLine, lastLine),
    anchorLine: firstLine,
    scrollRatio: maximumScroll > 0 ? Math.max(0, Math.min(1, scroller.scrollTop / maximumScroll)) : 0
  };
}

export function LatexEditor({
  projectId, value, filePath, readOnly, comments, focusComment, preferences, completionIndex, jumpTo, searchRequest,
  nativeSpellCheck, spellCheckIssues, spellCheckJump, collaboration, onChange, onSelection, onCommentClick, onSpellCheckReplace, onSpellCheckIgnore, onReferenceNavigate, onCursor, onSyncToPdf, onViewport,
  suggestions = noSuggestions, onSuggestionAction
}: Props) {
  const { t, i18n } = useTranslation();
  suggestionLabels.title = t("editor.suggestion");
  suggestionLabels.accept = t("editor.suggestionAccept");
  suggestionLabels.reject = t("editor.suggestionReject");
  suggestionLabels.hide = t("editor.suggestionHide");
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onSelectionRef = useRef(onSelection);
  const onCommentClickRef = useRef(onCommentClick);
  const onSpellCheckReplaceRef = useRef(onSpellCheckReplace);
  const onSpellCheckIgnoreRef = useRef(onSpellCheckIgnore);
  const onReferenceNavigateRef = useRef(onReferenceNavigate);
  const onCursorRef = useRef(onCursor);
  const onSyncToPdfRef = useRef(onSyncToPdf);
  const onViewportRef = useRef(onViewport);
  const spellCheckIssuesRef = useRef(spellCheckIssues);
  const handledSearchRequest = useRef(searchRequest);
  const completionIndexRef = useRef(completionIndex);
  const aiCompletionEnabledRef = useRef(preferences.aiCompletionEnabled);
  const preferencesRef = useRef(preferences);
  const appearance = useRef(new Compartment());
  const referenceNavigation = useRef(new Compartment());
  const mathHover = useRef(new Compartment());
  const vimMode = useRef(new Compartment());
  const vimStatusCleanup = useRef<(() => void) | null>(null);
  const viewportPublishTimer = useRef<number | null>(null);
  const [vimStatus, setVimStatus] = useState(preferences.vimMode ? "NORMAL" : "");
  const [spellSuggestionMenu, setSpellSuggestionMenu] = useState<SpellSuggestionMenu | null>(null);
  onChangeRef.current = onChange;
  onSelectionRef.current = onSelection;
  onCommentClickRef.current = onCommentClick;
  onSpellCheckReplaceRef.current = onSpellCheckReplace;
  onSpellCheckIgnoreRef.current = onSpellCheckIgnore;
  onReferenceNavigateRef.current = onReferenceNavigate;
  onCursorRef.current = onCursor;
  onSyncToPdfRef.current = onSyncToPdf;
  onViewportRef.current = onViewport;
  const suggestionsRef = useRef(suggestions);
  const onSuggestionActionRef = useRef(onSuggestionAction);
  suggestionsRef.current = suggestions;
  onSuggestionActionRef.current = onSuggestionAction;
  spellCheckIssuesRef.current = spellCheckIssues;
  completionIndexRef.current = completionIndex;
  aiCompletionEnabledRef.current = preferences.aiCompletionEnabled;
  preferencesRef.current = preferences;

  const syncVimStatus = (editor: EditorView, enabled: boolean) => {
    vimStatusCleanup.current?.();
    vimStatusCleanup.current = null;
    if (!enabled) {
      setVimStatus("");
      return;
    }
    const cm = getCM(editor);
    if (!cm) {
      setVimStatus("NORMAL");
      return;
    }
    const update = () => {
      const mode = cm.state.vim?.mode ?? (cm.state.vim?.insertMode ? "insert" : "normal");
      setVimStatus(mode.toUpperCase());
    };
    update();
    cm.on("vim-mode-change", update);
    vimStatusCleanup.current = () => cm.off("vim-mode-change", update);
  };

  const publishViewport = (editor: EditorView, immediate = false): void => {
    if (!collaboration) return;
    const publish = () => {
      viewportPublishTimer.current = null;
      onViewportRef.current(editorViewport(editor));
    };
    if (immediate) {
      if (viewportPublishTimer.current !== null) window.clearTimeout(viewportPublishTimer.current);
      publish();
      return;
    }
    if (viewportPublishTimer.current !== null) return;
    viewportPublishTimer.current = window.setTimeout(publish, 120);
  };

  useEffect(() => {
    if (!host.current) return;
    const isBibtexFile = /\.bib$/i.test(filePath);
    const isTexFile = /\.tex$/i.test(filePath);
    const collaborationUndoManager = collaboration && !readOnly ? collaboration.undoManager ?? null : null;
    const aiCompletionSource = !isBibtexFile && isTexFile
      ? createAiLatexCompletionSource({
        projectId,
        filePath,
        enabled: () => aiCompletionEnabledRef.current && !readOnly,
        detail: t("completions.ai")
      })
      : null;
    const wordMeaningInfo = createWordMeaningInfoProvider(() => ({
      projectId,
      mode: preferencesRef.current.translationMode,
      endpoint: preferencesRef.current.translationEndpoint,
      model: preferencesRef.current.translationModel,
      apiKey: preferencesRef.current.translationApiKey
    }), t);
    const state = EditorState.create({
      doc: collaboration?.text.toString() ?? value,
      extensions: [
        lineNumbers({ domEventHandlers: {
          mousedown(editor, block, event) {
            if (!isTexFile || !onSyncToPdfRef.current || !(event instanceof MouseEvent)
              || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return false;
            const line = editor.state.doc.lineAt(block.from);
            event.preventDefault();
            editor.dispatch({ selection: { anchor: line.from } });
            editor.focus();
            onSyncToPdfRef.current(line.number, 1);
            return true;
          }
        } }), foldGutter(), ...(collaboration ? [] : [history()]), drawSelection(), highlightActiveLine(), highlightSpecialChars(),
        isBibtexFile ? [bibtexLanguage, ...createBibtexEditorExtensions(localizedBibtexMessages(t))] : latexLanguage, syntaxHighlighting(defaultHighlightStyle),
        ...(isBibtexFile ? [] : [bracketMatching(), Prec.high(EditorView.inputHandler.of(latexAutoPairInput)), latexSkippedBracePair, latexFold]),
        closeBrackets(), indentOnInput(), commentMarks, inlineSuggestionField, spellCheckIssueMarks, activeSpellCheckIssueMarks,
        referenceNavigation.current.of(referenceNavigationSettings.of(referenceNavigationOptions(filePath, t))), latexReferenceMarks,
        mathHover.current.of(preferences.mathPreviewOnHover && supportsLatexMathHover(filePath) ? latexMathHover({
          loading: t("editor.mathPreviewLoading"), unavailable: t("editor.mathPreviewUnavailable"), preview: t("editor.mathPreview")
        }) : []),
        search({ top: false }), searchMatchCount(t), EditorState.phrases.of(searchPhrases(t)),
        autocompletion({
          override: [
            isBibtexFile ? bibtexCompletionSource : (context) => latexCompletions(context, t, completionIndexRef.current),
            ...(!isBibtexFile ? [(context: CompletionContext) => latexWordCompletions(context, t, wordMeaningInfo)] : []),
            ...(aiCompletionSource ? [aiCompletionSource] : [])
          ],
          activateOnTyping: true
        }),
        ...(collaborationUndoManager ? [vimHistoryCommands.of({
          undo: () => collaborationUndoManager.undo() !== null,
          redo: () => collaborationUndoManager.redo() !== null
        })] : []),
        vimMode.current.of(preferences.vimMode ? vim() : []),
        Prec.high(keymap.of([{ key: "Tab", run: acceptCompletionOrIndent }])),
        keymap.of([...closeBracketsKeymap, ...completionKeymap, ...searchKeymap, ...foldKeymap,
          ...(collaboration && !readOnly ? yUndoManagerKeymap : []), ...defaultKeymap,
          ...(collaboration ? [] : historyKeymap)]),
        ...(collaboration ? [yCollab(collaboration.text, collaboration.awareness, { undoManager: collaborationUndoManager ?? false })] : []),
        EditorState.readOnly.of(readOnly), appearance.current.of(editorAppearance(preferences, nativeSpellCheck)),
        EditorView.domEventHandlers({
          mousedown(event, editor) {
            if (isTexFile && onSyncToPdfRef.current && event.button === 0 && event.altKey
              && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.target instanceof Node
              && editor.contentDOM.contains(event.target)) {
              const position = editor.posAtCoords({ x: event.clientX, y: event.clientY });
              if (position === null) return false;
              const line = editor.state.doc.lineAt(position);
              event.preventDefault();
              editor.dispatch({ selection: { anchor: position } });
              editor.focus();
              onSyncToPdfRef.current(line.number, position - line.from + 1);
              return true;
            }
            const reference = referenceFromElement(event.target);
            if (!reference || !(event.ctrlKey || event.metaKey)) return false;
            event.preventDefault();
            onReferenceNavigateRef.current(reference);
            return true;
          },
          mousemove(event, editor) {
            const reference = referenceFromElement(event.target);
            editor.dom.classList.toggle("cm-reference-navigation-active", Boolean(reference && (event.ctrlKey || event.metaKey)));
            return false;
          },
          mouseleave(_event, editor) {
            editor.dom.classList.remove("cm-reference-navigation-active");
            return false;
          },
          click(event) {
            const element = (event.target as HTMLElement).closest<HTMLElement>("[data-comment-id]");
            if (element?.dataset.commentId) onCommentClickRef.current(element.dataset.commentId);
            return false;
          },
          contextmenu(event) {
            const element = (event.target as HTMLElement).closest<HTMLElement>("[data-spell-error]");
            if (!element) return false;
            const from = Number(element.dataset.spellFrom);
            const to = Number(element.dataset.spellTo);
            const issue = spellCheckIssuesRef.current.find((candidate) => candidate.from === from && candidate.to === to);
            if (!issue) return false;
            event.preventDefault();
            const width = 250;
            const height = Math.min(340, 134 + issue.suggestions.length * 34);
            setSpellSuggestionMenu({
              issue,
              left: Math.max(8, Math.min(event.clientX, window.innerWidth - width - 8)),
              top: Math.max(8, Math.min(event.clientY, window.innerHeight - height - 8))
            });
            return true;
          },
          blur(_event, editor) {
            const range = editor.state.selection.main;
            onSelectionRef.current(editor.state.sliceDoc(range.from, range.to), range.from, range.to);
            collaboration?.awareness.setLocalStateField("cursor", null);
            return false;
          }
        }),
        EditorView.updateListener.of((update) => {
          const loadedExternalDocument = update.transactions.some(
            (transaction) => transaction.annotation(externalDocumentUpdate)
          );
          // In collaborative workspaces yCollab writes to the same Y.Text
          // observed by ProjectWorkspace. Let that observer materialize the
          // source once, rather than converting the complete CodeMirror
          // document here and again in the Y.Text observer.
          if (update.docChanged && !loadedExternalDocument && !collaboration) {
            onChangeRef.current(update.state.doc.toString());
          }
          if (update.docChanged) setSpellSuggestionMenu(null);
          if (update.selectionSet || update.docChanged) {
            const range = update.state.selection.main;
            onSelectionRef.current(update.state.sliceDoc(range.from, range.to), range.from, range.to);
            const cursorLine = update.state.doc.lineAt(range.head);
            onCursorRef.current(cursorLine.number, range.head - cursorLine.from + 1, range.head);
          }
          if (update.viewportChanged || update.docChanged) publishViewport(update.view);
        })
      ]
    });
    view.current = new EditorView({ state, parent: host.current });
    publishViewport(view.current, true);
    syncVimStatus(view.current, preferences.vimMode);
    view.current.dispatch({ effects: [setCommentMarks.of(toMarks(comments)), setInlineSuggestions.of(suggestionsRef.current)] });
    // Suggestion toolbar buttons live inside widgets; handle them before
    // CodeMirror turns the press into a cursor move.
    const editorDom = view.current.dom;
    const onSuggestionPress = (event: MouseEvent) => {
      const button = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-suggestion-action]");
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      const item = suggestionsRef.current.find((candidate) => candidate.replyId === button.dataset.suggestionReply);
      const action = button.dataset.suggestionAction as "accept" | "reject" | "hide";
      if (item) onSuggestionActionRef.current?.(item, action);
    };
    editorDom.addEventListener("mousedown", onSuggestionPress, true);
    return () => {
      editorDom.removeEventListener("mousedown", onSuggestionPress, true);
      if (viewportPublishTimer.current !== null) window.clearTimeout(viewportPublishTimer.current);
      viewportPublishTimer.current = null;
      if (collaboration) onViewportRef.current(null);
      vimStatusCleanup.current?.();
      vimStatusCleanup.current = null;
      view.current?.destroy();
      view.current = null;
    };
  }, [projectId, filePath, readOnly, i18n.resolvedLanguage, collaboration?.text]);

  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const enabled = Boolean(onSyncToPdf && /\.tex$/i.test(filePath));
    editor.dom.classList.toggle("cm-pdf-sync-enabled", enabled);
    const gutter = editor.dom.querySelector(".cm-lineNumbers");
    if (enabled) gutter?.setAttribute("title", t("editor.sourceToPdfHint"));
    else gutter?.removeAttribute("title");
  }, [Boolean(onSyncToPdf), projectId, filePath, readOnly, i18n.resolvedLanguage, collaboration?.text]);

  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    editor.dispatch({ effects: [
      appearance.current.reconfigure(editorAppearance(preferences, nativeSpellCheck)),
      referenceNavigation.current.reconfigure(referenceNavigationSettings.of(referenceNavigationOptions(filePath, t))),
      mathHover.current.reconfigure(preferences.mathPreviewOnHover && supportsLatexMathHover(filePath) ? latexMathHover({
        loading: t("editor.mathPreviewLoading"), unavailable: t("editor.mathPreviewUnavailable"), preview: t("editor.mathPreview")
      }) : []),
      vimMode.current.reconfigure(preferences.vimMode ? vim() : [])
    ] });
    syncVimStatus(editor, preferences.vimMode);
    if (!preferences.aiCompletionEnabled) closeCompletion(editor);
  }, [preferences, nativeSpellCheck, filePath, i18n.resolvedLanguage]);

  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const currentSource = editor.state.doc.toString();
    const validIssues = spellCheckIssues.filter((issue) => issue.from >= 0 && issue.to <= currentSource.length && issue.to > issue.from);
    editor.dispatch({ effects: [setSpellCheckIssues.of(validIssues), setActiveSpellCheckIssue.of(null)] });
  }, [spellCheckIssues]);

  useEffect(() => {
    setSpellSuggestionMenu(null);
  }, [spellCheckIssues]);

  useEffect(() => {
    if (!spellSuggestionMenu) return;
    const editor = view.current;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest(".spell-suggestions-menu")) return;
      setSpellSuggestionMenu(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSpellSuggestionMenu(null);
    };
    const closeOnEditorScroll = () => setSpellSuggestionMenu(null);
    document.addEventListener("mousedown", closeOnOutsideClick, true);
    document.addEventListener("keydown", closeOnEscape, true);
    editor?.scrollDOM.addEventListener("scroll", closeOnEditorScroll, { passive: true });
    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick, true);
      document.removeEventListener("keydown", closeOnEscape, true);
      editor?.scrollDOM.removeEventListener("scroll", closeOnEditorScroll);
    };
  }, [spellSuggestionMenu, filePath]);

  useEffect(() => {
    const editor = view.current;
    if (collaboration || !editor || editor.state.doc.toString() === value) return;
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: value },
      annotations: externalDocumentUpdate.of(true)
    });
  }, [value, collaboration]);

  useEffect(() => {
    view.current?.dispatch({ effects: setCommentMarks.of(toMarks(comments)) });
  }, [comments]);

  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    editor.dispatch({ effects: setInlineSuggestions.of(suggestions) });
  }, [suggestions]);

  // Bring a newly shown suggestion into view, centred on the changed passage.
  const suggestionKey = suggestions.map((item) => item.replyId).join(",");
  useEffect(() => {
    const editor = view.current;
    const first = suggestionsRef.current[0];
    if (!editor || !first) return;
    const from = locateSuggestion(editor.state.doc.toString(), first.original, first.hint);
    if (from < 0) return;
    editor.dispatch({ effects: EditorView.scrollIntoView(from, { y: "start", yMargin: 80 }) });
  }, [suggestionKey]);

  useEffect(() => {
    const editor = view.current;
    if (!editor || !focusComment || focusComment.orphaned) return;
    const from = Math.min(focusComment.startOffset, editor.state.doc.length);
    const to = Math.min(Math.max(from, focusComment.endOffset), editor.state.doc.length);
    // With a suggested edit on show, keep the passage unselected so the
    // selection popup does not cover the inline diff.
    const showingSuggestion = suggestionsRef.current.some((item) => item.commentId === focusComment.id);
    editor.dispatch({ selection: showingSuggestion ? { anchor: from } : { anchor: from, head: to }, effects: EditorView.scrollIntoView(from, { y: "center" }) });
    if (!showingSuggestion) editor.focus();
  }, [focusComment]);

  useEffect(() => {
    const editor = view.current;
    if (!editor || !jumpTo) return;
    const lineNumber = Math.max(1, Math.min(editor.state.doc.lines, jumpTo.line));
    const line = editor.state.doc.line(lineNumber);
    const position = Math.min(line.to, line.from + Math.max(0, jumpTo.column - 1));
    editor.dispatch({
      selection: { anchor: line.from, head: line.to },
      effects: jumpTo.viewport ? [] : EditorView.scrollIntoView(position, { y: "center", yMargin: 60 })
    });
    if (jumpTo.viewport) {
      const targetRatio = jumpTo.viewport.scrollRatio;
      editor.requestMeasure({
        read: (view) => {
          const scroller = view.scrollDOM;
          return Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        },
        write: (maximumScroll, view) => {
          if (view === editor) view.scrollDOM.scrollTop = maximumScroll * targetRatio;
        }
      });
    }
    editor.focus();
  }, [jumpTo?.nonce]);

  useEffect(() => {
    const editor = view.current;
    if (!editor || !spellCheckJump) return;
    const from = Math.max(0, Math.min(spellCheckJump.from, editor.state.doc.length));
    const to = Math.max(from, Math.min(spellCheckJump.to, editor.state.doc.length));
    editor.dispatch({
      selection: { anchor: from },
      effects: [
        setActiveSpellCheckIssue.of({ from, to }),
        EditorView.scrollIntoView(from, { y: "center", yMargin: 60 })
      ]
    });
    editor.focus();
  }, [spellCheckJump?.nonce]);

  useEffect(() => {
    const editor = view.current;
    if (!editor || searchRequest === 0 || searchRequest === handledSearchRequest.current) return;
    handledSearchRequest.current = searchRequest;
    openSearchPanel(editor);
  }, [searchRequest]);

  return <div className="editor-shell" style={{
    fontFamily: `${editorFontStack(preferences.font)}, ${editorChineseFontStack(preferences.chineseFont)}, ui-monospace, monospace`,
    fontSize: `${preferences.fontSize}px`,
    lineHeight: preferences.lineHeight
  }}>
    <div className="editor-host" ref={host} />
    {spellSuggestionMenu && <div className="spell-suggestions-menu" role="menu" aria-label={t("editor.writingSuggestions")} onMouseDown={(event) => event.stopPropagation()}>
      <div className="spell-suggestions-title">{t("editor.writingSuggestions")}</div>
      {spellSuggestionMenu.issue.message && <div className="spell-suggestions-message">{spellSuggestionMenu.issue.message}</div>}
      {spellSuggestionMenu.issue.suggestions.map((suggestion, index) => <button key={`${suggestion}-${index}`} type="button" role="menuitem" disabled={readOnly} title={readOnly ? t("editor.spellCheckReadOnly") : t("editor.replaceWith", { word: suggestion || t("editor.removeText") })} onClick={() => { onSpellCheckReplaceRef.current(spellSuggestionMenu.issue, suggestion); setSpellSuggestionMenu(null); }}>{suggestion || t("editor.removeText")}</button>)}
      {spellSuggestionMenu.issue.suggestions.length === 0 && <span className="spell-suggestions-empty">{t("editor.noWritingSuggestions")}</span>}
      {readOnly && spellSuggestionMenu.issue.suggestions.length > 0 && <span className="spell-suggestions-readonly">{t("editor.spellCheckReadOnly")}</span>}
      <button type="button" role="menuitem" disabled={readOnly} title={readOnly ? t("editor.spellCheckReadOnly") : t("editor.ignoreWritingIssue")} onClick={() => { void onSpellCheckIgnoreRef.current(spellSuggestionMenu.issue); setSpellSuggestionMenu(null); }}>{t("editor.ignoreWritingIssue")}</button>
    </div>}
    {preferences.vimMode && <div className="vim-editor-status" role="status" aria-live="polite"><span>--{vimStatus || "NORMAL"}--</span></div>}
  </div>;
}

function acceptCompletionOrIndent(editor: EditorView): boolean {
  return acceptCompletion(editor) || Boolean(indentWithTab.run?.(editor));
}

function searchPhrases(t: TFunction): Record<string, string> {
  return {
    "Find": t("editor.search.find"),
    "Replace": t("editor.search.replace"),
    "next": t("editor.search.next"),
    "previous": t("editor.search.previous"),
    "all": t("editor.search.all"),
    "match case": t("editor.search.matchCase"),
    "regexp": t("editor.search.regexp"),
    "by word": t("editor.search.wholeWord"),
    "replace": t("editor.search.replaceNext"),
    "replace all": t("editor.search.replaceAll"),
    "close": t("common.close"),
    "current match": t("editor.search.currentMatch"),
    "on line": t("editor.search.onLine"),
    "replaced match on line $": t("editor.search.replacedMatchOnLine"),
    "replaced $ matches": t("editor.search.replacedMatches"),
    "Go to line": t("editor.search.goToLine"),
    "go": t("editor.search.go")
  };
}

function searchMatchCount(t: TFunction) {
  return ViewPlugin.fromClass(class {
    private frame: number | null = null;
    private document: EditorState["doc"];
    private signature = "";
    private count = 0;

    constructor(private readonly view: EditorView) {
      this.document = view.state.doc;
      this.schedule();
    }

    update(): void {
      this.schedule();
    }

    destroy(): void {
      if (this.frame !== null) cancelAnimationFrame(this.frame);
    }

    private schedule(): void {
      if (this.frame !== null) cancelAnimationFrame(this.frame);
      this.frame = requestAnimationFrame(() => {
        this.frame = null;
        this.render();
      });
    }

    private render(): void {
      if (!searchPanelOpen(this.view.state)) return;
      const panel = this.view.dom.querySelector<HTMLElement>(".cm-panel.cm-search");
      if (!panel) return;
      let status = panel.querySelector<HTMLElement>(".cm-search-count");
      if (!status) {
        status = document.createElement("span");
        status.className = "cm-search-count";
        status.setAttribute("role", "status");
        status.setAttribute("aria-live", "polite");
        const close = panel.querySelector("[name=close]");
        panel.insertBefore(status, close);
      }
      const query = getSearchQuery(this.view.state);
      const signature = searchQuerySignature(query);
      if (this.document !== this.view.state.doc || this.signature !== signature) {
        this.document = this.view.state.doc;
        this.signature = signature;
        this.count = countSearchMatches(this.view.state, query);
      }
      status.textContent = !query.search ? ""
        : !query.valid ? t("editor.search.invalidQuery")
          : this.count === 0 ? t("editor.search.noMatches")
            : t("editor.search.matchCount", { count: this.count });
    }
  });
}

function editorAppearance(preferences: EditorPreferences, nativeSpellCheck: boolean) {
  return [
    EditorView.contentAttributes.of({
      // The optional host Harper CLI normally provides server-side checks. If
      // it is unavailable, enable the browser checker as a lightweight fallback.
      spellcheck: nativeSpellCheck ? "true" : "false",
      autocorrect: "off",
      autocapitalize: "off",
      autocomplete: "off",
      lang: "en-US"
    }),
    EditorView.theme({
      "&": { fontSize: `${preferences.fontSize}px` },
      ".cm-scroller": { fontFamily: "inherit", lineHeight: "inherit" },
      ".cm-content": { fontFamily: "inherit", fontSize: "inherit" },
      ".cm-gutters": { fontFamily: "inherit", fontSize: "inherit" }
    }),
    preferences.lineWrapping ? EditorView.lineWrapping : []
  ];
}

function referenceNavigationOptions(filePath: string, t: TFunction): ReferenceNavigationSettings {
  const enabled = /\.(?:tex|sty|cls)$/i.test(filePath);
  return {
    enabled,
    title: (reference) => reference.kind === "citation"
      ? t("editor.citationJumpHint", { key: reference.key })
      : t("editor.labelJumpHint", { key: reference.key })
  };
}

function buildSpellCheckIssueDecorations(issues: SpellCheckIssue[], documentLength: number): DecorationSet {
  const ranges = issues
    .map((issue) => ({ from: Math.max(0, Math.min(documentLength, issue.from)), to: Math.max(0, Math.min(documentLength, issue.to)), word: issue.word, kind: issue.kind, message: issue.message }))
    .filter((issue) => issue.to > issue.from)
    .sort((left, right) => left.from - right.from || left.to - right.to);
  return Decoration.set(ranges.map((issue) => Decoration.mark({
    class: issue.kind === "spelling" ? "cm-spell-error" : "cm-grammar-warning",
    attributes: {
      title: issue.message || issue.word,
      "data-spell-error": "true",
      "data-spell-kind": issue.kind,
      "data-spell-from": String(issue.from),
      "data-spell-to": String(issue.to)
    }
  }).range(issue.from, issue.to)), true);
}

const noSuggestions: InlineSuggestion[] = [];

function buildSuggestionDecorations(items: InlineSuggestion[], source: string): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  for (const item of items) {
    const from = locateSuggestion(source, item.original, item.hint);
    if (from < 0) continue;
    const to = from + item.original.length;
    ranges.push(Decoration.mark({ class: "cm-suggestion-range" }).range(from, to));
    let position = from;
    for (const piece of suggestionPieces(item.original, item.replacement)) {
      if (piece.kind === "equal") {
        position += piece.text.length;
      } else if (piece.kind === "delete") {
        ranges.push(Decoration.mark({ class: "cm-suggestion-del" }).range(position, position + piece.text.length));
        position += piece.text.length;
      } else {
        ranges.push(Decoration.widget({ widget: new SuggestionInsertWidget(piece.text), side: 1 }).range(position));
      }
    }
    ranges.push(Decoration.widget({ widget: new SuggestionToolbarWidget(item.replyId, item.canDecide), side: 2 }).range(to));
  }
  return Decoration.set(ranges, true);
}

class SuggestionInsertWidget extends WidgetType {
  constructor(private readonly text: string) { super(); }
  eq(other: SuggestionInsertWidget): boolean { return other.text === this.text; }
  toDOM(): HTMLElement {
    const element = document.createElement("span");
    element.className = "cm-suggestion-ins";
    element.textContent = this.text;
    return element;
  }
}

class SuggestionToolbarWidget extends WidgetType {
  constructor(private readonly replyId: string, private readonly canDecide: boolean) { super(); }
  eq(other: SuggestionToolbarWidget): boolean { return other.replyId === this.replyId && other.canDecide === this.canDecide; }
  toDOM(): HTMLElement {
    const bar = document.createElement("span");
    bar.className = "cm-suggestion-toolbar";
    const label = document.createElement("span");
    label.className = "cm-suggestion-label";
    label.textContent = suggestionLabels.title;
    bar.append(label);
    const button = (action: string, text: string, className: string) => {
      const element = document.createElement("button");
      element.type = "button";
      element.className = className;
      element.textContent = text;
      element.dataset.suggestionAction = action;
      element.dataset.suggestionReply = this.replyId;
      bar.append(element);
    };
    if (this.canDecide) {
      button("accept", suggestionLabels.accept, "accept");
      button("reject", suggestionLabels.reject, "reject");
    }
    button("hide", suggestionLabels.hide, "hide");
    return bar;
  }
  ignoreEvent(): boolean { return true; }
}

/** Localized once per render of the editor; widgets are plain DOM. */
const suggestionLabels = { title: "Suggested edit", accept: "Accept", reject: "Reject", hide: "Hide" };

function toMarks(comments: Comment[]): CommentMark[] {
  return comments.map((comment) => ({
    id: comment.id, from: comment.startOffset, to: comment.endOffset,
    resolved: comment.resolved, orphaned: comment.orphaned
  }));
}

function buildCommentDecorations(marks: CommentMark[], documentLength: number): DecorationSet {
  // Resolved discussions remain available in the comments panel, but should
  // leave the source completely unmarked so finished work reads normally.
  const ranges = marks.filter((mark) => !mark.orphaned && !mark.resolved).flatMap((mark) => {
    const from = Math.max(0, Math.min(documentLength, mark.from));
    const to = Math.max(from, Math.min(documentLength, mark.to));
    const className = "cm-source-comment";
    if (from === to) {
      return [Decoration.widget({ widget: new CommentPin(mark.id, className), side: 1 }).range(from)];
    }
    return [
      Decoration.mark({ class: className }).range(from, to),
      Decoration.widget({ widget: new CommentPin(mark.id, className), side: 1 }).range(to)
    ];
  });
  return Decoration.set(ranges, true);
}

class CommentPin extends WidgetType {
  constructor(private readonly id: string, private readonly className: string) { super(); }
  toDOM(): HTMLElement {
    const pin = document.createElement("span");
    pin.className = `${this.className} cm-comment-pin`;
    pin.dataset.commentId = this.id;
    pin.textContent = "●";
    return pin;
  }
}
