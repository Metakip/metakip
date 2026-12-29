import { defaultKeymap, indentWithTab } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import {
  bracketMatching,
  indentOnInput,
  syntaxHighlighting,
  syntaxTree,
} from '@codemirror/language';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import { dropCursor, EditorView, highlightSpecialChars, keymap } from '@codemirror/view';
import type { HocuspocusProvider } from '@hocuspocus/provider';
import type { SyntaxNode } from '@lezer/common';
import type { CommentAnchor } from '@metakip/shared';
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import * as Y from 'yjs';
import {
  deleteEmptyCodeFence,
  exitCodeBlock,
  handleCodeFenceInput,
  insertCodeBlockTab,
  pasteCodeBlockText,
} from '../components/editor/codeBlockCommands';
import { moveToAdjacentTableCell } from '../components/editor/editorTableCommands';
import { inlineFormattingState } from '../components/editor/inlineFormattingCommands';
import { resolveCodeFenceLanguage } from '../editor/codemirror/codeLanguages';
import { collaborationCursors } from '../editor/codemirror/collaborationCursors';
import { anchorFromSelection, commentAnchorHighlight } from '../editor/codemirror/commentAnchors';
import { createEditorOutline, type OutlineListener } from '../editor/codemirror/editorOutline';
import type { HeadingWikiLinkResolver } from '../editor/codemirror/headings';
import { editorHighlightStyle } from '../editor/codemirror/highlightStyle';
import { createImageUploads } from '../editor/codemirror/imageUploads';
import { livePreview } from '../editor/codemirror/livePreview';
import { markdownExtensions } from '../editor/codemirror/markdownSyntax';
import { getEditorSuggestionTrigger } from '../editor/codemirror/suggestionTriggers';
import { escapeMarkdownLinkLabel, markdownLink } from '../editor/codemirror/visualEditorTargets';
import {
  convertDelimitedToMarkdown,
  isLikelyMarkdown,
  markdownPasteCaret,
} from '../editor/utils/markdownPaste';
import { routeEditorPaste } from '../editor/utils/pasteRouter';
import type { UrlPasteIntent } from '../editor/utils/urlPaste';
import type { WikiLinkNavigationTarget, WikiLinkReference } from '../editor/wikiLinkPresentations';
import { getLogger } from '../logger-init';
import type { ImageUploader } from '../utils/imageUpload';

export type CodeMirrorInitializationState =
  { status: 'initializing' } | { status: 'ready' } | { status: 'error'; error: unknown };

type SuggestionPosition = { x: number; y: number; top?: number; bottom?: number };

interface UseCodeMirrorProps {
  initialValue?: string;
  onChange?: (markdown: string) => void;
  doc?: Y.Doc;
  provider?: HocuspocusProvider;
  onWikiLinkClick?: ((target: WikiLinkNavigationTarget) => void) | undefined;
  onWikiLinkResolved?: ((reference: WikiLinkReference, title: string) => void) | undefined;
  onWikiLinkSuggest?: (isOpen: boolean, query: string, position: SuggestionPosition | null) => void;
  onSlashMenuSuggest?: (
    isOpen: boolean,
    query: string,
    position: SuggestionPosition | null,
    range: { from: number; to: number } | null,
  ) => void;
  readOnly?: boolean;
  onImageUpload?: ImageUploader;
  onOutlineChange?: OutlineListener;
  resolveHeadingWikiLink?: HeadingWikiLinkResolver;
  commentAnchors: readonly CommentAnchor[];
  onDocumentChange?: (view: EditorView) => void;
  onCommentSelection?: (
    anchor: CommentAnchor | null,
    position: { left: number; right: number; top: number; bottom: number } | null,
  ) => void;
}

function editingMode(readOnly = false) {
  return [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)];
}

function handleDividerInput(view: EditorView, from: number, to: number, text: string): boolean {
  if (from !== to || view.state.selection.main.from !== from) return false;
  const line = view.state.doc.lineAt(from);
  if (view.state.sliceDoc(from, line.to)) return false;
  const candidate = `${view.state.sliceDoc(line.from, from)}${text}`;
  if (candidate !== '---' && candidate !== '___ ' && candidate !== '*** ') return false;
  let node: SyntaxNode | null = syntaxTree(view.state).resolveInner(from, -1);
  while (node) {
    if (node.name === 'FencedCode' || node.name === 'Blockquote' || node.name === 'ListItem') {
      return false;
    }
    node = node.parent;
  }
  view.dispatch({
    changes: { from: line.from, to: line.to, insert: '---\n' },
    selection: { anchor: line.from + 4 },
    scrollIntoView: true,
    userEvent: 'input',
  });
  return true;
}

function insertText(view: EditorView, text: string): void {
  const { from, to } = view.state.selection.main;
  view.dispatch({
    changes: { from, to, insert: text },
    selection: { anchor: from + markdownPasteCaret(text) },
    scrollIntoView: true,
    userEvent: 'input.paste',
  });
}

function isCodeNode(name: string): boolean {
  return name === 'InlineCode' || name === 'FencedCode' || name === 'CodeMark';
}

function isCodeContext(view: EditorView): boolean {
  const { from, to } = view.state.selection.main;
  const tree = syntaxTree(view.state);
  let containsCode = false;

  tree.iterate({
    from,
    to,
    enter(node) {
      if (isCodeNode(node.name)) containsCode = true;
    },
  });
  if (containsCode) return true;

  const hasCodeAncestor = (position: number, side: -1 | 1): boolean => {
    let node: SyntaxNode | null = tree.resolveInner(position, side);
    while (node) {
      if (isCodeNode(node.name)) return true;
      node = node.parent;
    }
    return false;
  };

  return hasCodeAncestor(from, -1) || hasCodeAncestor(to, 1);
}

const nonPlainMarkdown =
  /code|horizontalrule|html|link|comment|processing|escape|entity|image|mark|url|math|delimiter/i;

function selectionCrossesMarkdownSyntax(view: EditorView): boolean {
  const { from, to } = view.state.selection.main;
  let crossesNode = false;
  syntaxTree(view.state).iterate({
    from,
    to,
    enter(node) {
      if (node.from > from || nonPlainMarkdown.test(node.name)) crossesNode = true;
    },
    leave(node) {
      if (node.to < to) crossesNode = true;
    },
  });
  return crossesNode;
}

function handleUrlPaste(view: EditorView, intent: UrlPasteIntent): boolean {
  if (isCodeContext(view)) return false;
  if (intent.kind === 'uri-list') {
    insertText(view, intent.urls.join('\n\n'));
    return true;
  }
  const { from, to } = view.state.selection.main;
  if (from === to) return false;
  if (selectionCrossesMarkdownSyntax(view)) return false;
  const label = view.state.sliceDoc(from, to);
  const link = markdownLink(label, intent.url);
  const escapedLabel = escapeMarkdownLinkLabel(label);
  view.dispatch({
    changes: { from, to, insert: link },
    selection:
      view.state.selection.main.anchor <= view.state.selection.main.head
        ? { anchor: from + 1, head: from + 1 + escapedLabel.length }
        : { anchor: from + 1 + escapedLabel.length, head: from + 1 },
    scrollIntoView: true,
    userEvent: 'input.paste',
  });
  return true;
}

export function useCodeMirror(props: UseCodeMirrorProps) {
  const {
    initialValue,
    doc,
    provider,
    onWikiLinkClick,
    resolveHeadingWikiLink,
    commentAnchors,
    readOnly = false,
  } = props;
  // Long-lived CodeMirror listeners must see committed callbacks without recreating the view.
  const latest = useEffectEvent(() => props);
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [editor, setEditor] = useState<EditorView | null>(null);
  const [initializationState, setInitializationState] = useState<CodeMirrorInitializationState>({
    status: 'initializing',
  });
  const [initializationAttempt, setInitializationAttempt] = useState(0);
  const [readOnlyCompartment] = useState(() => new Compartment());
  const [commentAnchorsCompartment] = useState(() => new Compartment());
  const imageUploadsRef = useRef<ReturnType<typeof createImageUploads> | null>(null);
  const outlineRef = useRef<ReturnType<typeof createEditorOutline> | null>(null);

  const retryInitialization = useCallback(() => {
    setInitializationState({ status: 'initializing' });
    setInitializationAttempt((attempt) => attempt + 1);
  }, []);
  const refreshHeadingResolver = useCallback(() => outlineRef.current?.refresh(), []);

  useEffect(() => {
    if (!container) return undefined;
    void initializationAttempt;
    let view: EditorView | null = null;
    let undoManager: Y.UndoManager | null = null;
    let imageUploads: ReturnType<typeof createImageUploads> | null = null;
    let outline: ReturnType<typeof createEditorOutline> | null = null;
    setInitializationState({ status: 'initializing' });
    try {
      imageUploads = createImageUploads({ getUploader: () => latest().onImageUpload });
      imageUploadsRef.current = imageUploads;
      const collaborativeText = doc?.getText('content');
      // Keep browser-native caret/selection, matching the previous editor (also over cell backgrounds).
      const extensions = [
        imageUploads.extension,
        highlightSpecialChars(),
        dropCursor(),
        indentOnInput(),
        bracketMatching(),
        syntaxHighlighting(editorHighlightStyle, { fallback: true }),
        markdown({
          extensions: markdownExtensions,
          codeLanguages: resolveCodeFenceLanguage,
          completeHTMLTags: false,
          pasteURLAsLink: false,
        }),
        inlineFormattingState,
        livePreview({
          ...(onWikiLinkClick !== undefined ? { onWikiLinkClick } : {}),
          ...(resolveHeadingWikiLink !== undefined ? { resolveHeadingWikiLink } : {}),
          onWikiLinkResolved: (reference, title) => {
            latest().onWikiLinkResolved?.(reference, title);
            outline?.refresh();
          },
        }),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ spellcheck: 'false', class: 'codemirror-editor-view' }),
        EditorView.exceptionSink.of((error) => {
          getLogger().error`CodeMirror extension failed: ${error}`;
        }),
        readOnlyCompartment.of(editingMode(latest().readOnly)),
        commentAnchorsCompartment.of(commentAnchorHighlight(latest().commentAnchors)),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged && !update.selectionSet && !update.viewportChanged) return;
          const {
            onChange,
            onDocumentChange,
            onCommentSelection,
            onWikiLinkSuggest,
            onSlashMenuSuggest,
          } = latest();
          if (update.docChanged) {
            outline?.schedule();
            onChange?.(update.state.doc.toString());
            onDocumentChange?.(update.view);
          } else if (update.viewportChanged) {
            outline?.publish();
          }
          const selection = update.state.selection.main;
          if (onCommentSelection && (update.docChanged || update.selectionSet)) {
            const anchor = selection.empty
              ? null
              : anchorFromSelection(update.state.doc.toString(), selection.from, selection.to);
            const coords = anchor ? update.view.coordsAtPos(selection.to) : null;
            onCommentSelection(
              anchor,
              coords
                ? { left: coords.left, right: coords.right, top: coords.top, bottom: coords.bottom }
                : null,
            );
          }
          if (!onSlashMenuSuggest && !onWikiLinkSuggest) return;
          const trigger = getEditorSuggestionTrigger(update.state);
          const coordinates = trigger && update.view.coordsAtPos(selection.head);
          const position = coordinates
            ? {
                x: coordinates.left,
                y: coordinates.bottom + 5,
                top: coordinates.top,
                bottom: coordinates.bottom,
              }
            : null;
          if (trigger?.kind === 'wiki-link') {
            onWikiLinkSuggest?.(true, trigger.query, position);
          } else {
            onWikiLinkSuggest?.(false, '', null);
          }
          if (trigger?.kind === 'slash-command') {
            onSlashMenuSuggest?.(true, trigger.query, position, {
              from: trigger.from,
              to: trigger.to,
            });
          } else {
            onSlashMenuSuggest?.(false, '', null, null);
          }
        }),
        EditorView.domEventHandlers({
          paste: (event, currentView) => {
            if (currentView.state.readOnly) return false;
            const text = event.clipboardData?.types.includes('text/plain')
              ? event.clipboardData.getData('text/plain')
              : undefined;
            if (text !== undefined && pasteCodeBlockText(currentView, text)) {
              event.preventDefault();
              return true;
            }
            const handled = routeEditorPaste(event.clipboardData, {
              handleUrl: (intent) => handleUrlPaste(currentView, intent),
              convertDelimitedToMarkdown,
              handleMarkdown: (text) => insertText(currentView, text.replace(/\r\n?/g, '\n')),
              isLikelyMarkdown,
            });
            if (handled) event.preventDefault();
            return handled;
          },
        }),
        EditorView.inputHandler.of(handleDividerInput),
        EditorView.inputHandler.of(handleCodeFenceInput),
        Prec.highest(
          keymap.of([
            ...yUndoManagerKeymap,
            { key: 'Enter', run: exitCodeBlock },
            { key: 'Mod-Enter', run: (view) => exitCodeBlock(view, true) },
            { key: 'Backspace', run: deleteEmptyCodeFence },
            { key: 'Tab', run: (view) => moveToAdjacentTableCell(view, 1) },
            { key: 'Tab', run: insertCodeBlockTab },
            { key: 'Shift-Tab', run: (view) => moveToAdjacentTableCell(view, -1) },
          ]),
        ),
        // Mod-i belongs to italic in the app, not CodeMirror's select-parent-syntax command.
        keymap.of([...defaultKeymap.filter((binding) => binding.key !== 'Mod-i'), indentWithTab]),
      ];

      if (collaborativeText) {
        undoManager = new Y.UndoManager(collaborativeText);
        extensions.push(yCollab(collaborativeText, null, { undoManager }));
        if (provider?.awareness) {
          extensions.push(collaborationCursors(provider.awareness, collaborativeText));
        }
      }

      view = new EditorView({
        parent: container,
        state: EditorState.create({
          doc: collaborativeText?.toString() ?? initialValue ?? '',
          extensions,
        }),
      });
      outline = createEditorOutline(view, () => latest().onOutlineChange, resolveHeadingWikiLink);
      outlineRef.current = outline;
      setEditor(view);
      outline.schedule();
      setInitializationState({ status: 'ready' });
    } catch (error) {
      imageUploads?.dispose();
      if (imageUploadsRef.current === imageUploads) imageUploadsRef.current = null;
      view?.destroy();
      undoManager?.destroy();
      setEditor(null);
      setInitializationState({ status: 'error', error });
    }
    return () => {
      imageUploads?.dispose();
      if (imageUploadsRef.current === imageUploads) imageUploadsRef.current = null;
      outline?.dispose();
      outlineRef.current = null;
      setEditor((current) => (current === view ? null : current));
      latest().onOutlineChange?.([], null);
      view?.destroy();
      undoManager?.destroy();
    };
  }, [
    container,
    commentAnchorsCompartment,
    readOnlyCompartment,
    doc,
    initialValue,
    initializationAttempt,
    onWikiLinkClick,
    provider,
    resolveHeadingWikiLink,
  ]);

  useEffect(() => {
    if (!editor) return;
    editor.dispatch({
      effects: commentAnchorsCompartment.reconfigure(commentAnchorHighlight(commentAnchors)),
    });
  }, [editor, commentAnchors, commentAnchorsCompartment]);

  useEffect(() => {
    if (!editor) return;
    editor.dispatch({
      effects: readOnlyCompartment.reconfigure(editingMode(readOnly)),
    });
  }, [editor, readOnly, readOnlyCompartment]);

  return {
    setContainer,
    editor,
    initializationState,
    retryInitialization,
    uploadImage: (file: File) => {
      if (!editor || editor.state.readOnly) return;
      imageUploadsRef.current?.uploadFiles(editor, [file]);
    },
    refreshHeadingResolver,
  };
}
