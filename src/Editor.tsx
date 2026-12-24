import { useEffect, useRef } from 'react';
import * as monaco from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/languages/definitions/cpp/register.js';
import 'monaco-editor/languages/definitions/markdown/register.js';
import 'monaco-editor/editor/browser/coreCommands.js';
import 'monaco-editor/editor/contrib/find/browser/findController.js';
import 'monaco-editor/editor/contrib/suggest/browser/suggestController.js';
import 'monaco-editor/editor/contrib/snippet/browser/snippetController2.js';
import 'monaco-editor/editor/contrib/hover/browser/hoverContribution.js';
import 'monaco-editor/editor/contrib/folding/browser/folding.js';
import 'monaco-editor/editor/contrib/linesOperations/browser/linesOperations.js';
import 'monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js';
import 'monaco-editor/editor/contrib/wordOperations/browser/wordOperations.js';
import 'monaco-editor/editor/contrib/multicursor/browser/multicursor.js';
import 'monaco-editor/editor/contrib/dropOrPasteInto/browser/copyPasteContribution.js';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import { isCodeFile } from '../shared/files';
import type { Diagnostic, LiveDiagnostic, Settings, TutorCodeAttachment } from '../shared/types';
import { configureCompletion } from './completion';

(globalThis as typeof globalThis & { MonacoEnvironment: unknown }).MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

monaco.editor.defineTheme('codementor-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '7E8C9E', fontStyle: 'italic' },
    { token: 'keyword', foreground: 'C8A6E8' },
    { token: 'keyword.directive', foreground: 'D2A8FF' },
    { token: 'string', foreground: 'B7D697' },
    { token: 'number', foreground: 'E6BE86' },
  ],
  colors: {
    'editor.background': '#191C23',
    'editor.foreground': '#E0E6ED',
    'editorLineNumber.foreground': '#7A879A',
    'editorLineNumber.activeForeground': '#DFE7F4',
    'editor.lineHighlightBackground': '#222834',
    'editor.lineHighlightBorder': '#222834',
    'editor.selectionBackground': '#365381',
    'editor.inactiveSelectionBackground': '#293D5C',
    'editorCursor.foreground': '#9CBFFF',
    'editorIndentGuide.background1': '#303846',
    'editorIndentGuide.activeBackground1': '#4B5669',
    'editorWidget.background': '#20242C',
    'editorWidget.border': '#353D4A',
    'editorSuggestWidget.selectedBackground': '#273B5A',
    'editorError.foreground': '#F2A1AD',
    'editorWarning.foreground': '#F1CA89',
    'diffEditor.insertedTextBackground': '#3FB97836',
    'diffEditor.removedTextBackground': '#F2748536',
  },
});

monaco.editor.defineTheme('codementor-light', {
  base: 'vs',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '476C57', fontStyle: 'italic' },
    { token: 'keyword', foreground: '1D52AA' },
    { token: 'keyword.directive', foreground: '754598' },
    { token: 'string', foreground: 'A3304B' },
    { token: 'number', foreground: '2A715D' },
  ],
  colors: {
    'editor.background': '#FFFFFF',
    'editor.foreground': '#242934',
    'editorLineNumber.foreground': '#687688',
    'editorLineNumber.activeForeground': '#30466C',
    'editor.lineHighlightBackground': '#F4F7FC',
    'editor.lineHighlightBorder': '#F4F7FC',
    'editor.selectionBackground': '#CDE0FF',
    'editor.inactiveSelectionBackground': '#E1EBFB',
    'editorCursor.foreground': '#1D5FCF',
    'editorIndentGuide.background1': '#E5EAF1',
    'editorIndentGuide.activeBackground1': '#A8B8CE',
    'editorWidget.background': '#F7F8FA',
    'editorWidget.border': '#CBD3DF',
    'editorSuggestWidget.selectedBackground': '#E6EFFF',
    'editorError.foreground': '#A82738',
    'editorWarning.foreground': '#835318',
    'diffEditor.insertedTextBackground': '#5DB98440',
    'diffEditor.removedTextBackground': '#D775803A',
  },
});

const models = new Map<string, monaco.editor.ITextModel>();
const viewStates = new Map<string, monaco.editor.ICodeEditorViewState>();
// Monaco retains the model across diff/normal view switches; its alternative
// version returns to the saved value on undo, unlike a text comparison.
const patchVersions = new WeakMap<monaco.editor.ITextModel, Map<number, string>>();

export const setEditorTheme = (theme: Settings['theme']) => monaco.editor.setTheme(`codementor-${theme}`);

export function disposeModels(keep: string[]): void {
  const keepSet = new Set(keep);
  for (const [key, model] of models) {
    if (!keepSet.has(key)) {
      model.dispose();
      models.delete(key);
      viewStates.delete(key);
    }
  }
}

export type EditorHandle = {
  command: (name: string) => void;
  reveal: (line: number, column: number) => void;
  text: () => string;
  apply: (expected: string, replacement: string, queryId: string) => boolean;
};

interface EditorProps {
  id: string;
  path: string;
  value: string;
  settings: Settings;
  diagnostics: Diagnostic[];
  liveDiagnostics: LiveDiagnostic[];
  original?: string;
  proposal?: string;
  renderSideBySide?: boolean;
  onChange: (value: string) => void;
  onPosition: (line: number, column: number) => void;
  handle: React.RefObject<EditorHandle | null>;
  onAttachSelection: (code: TutorCodeAttachment) => void;
  onPatchUndo: (queryId: string) => void;
  onEdit: (inserted: number, deleted: number) => void;
}

const toMarkerSeverity = (severity: Diagnostic['severity']) =>
  severity === 'error'
    ? monaco.MarkerSeverity.Error
    : severity === 'warning'
      ? monaco.MarkerSeverity.Warning
      : monaco.MarkerSeverity.Info;

export default function Editor({
  id,
  path,
  value,
  settings,
  diagnostics,
  liveDiagnostics,
  original,
  proposal,
  renderSideBySide = true,
  onChange,
  onEdit,
  onPatchUndo,
  onPosition,
  onAttachSelection,
  handle,
}: EditorProps) {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const diff = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);

  const callbacks = useRef({ onChange, onPatchUndo, onEdit, onPosition, onAttachSelection });
  callbacks.current = { onChange, onPatchUndo, onEdit, onPosition, onAttachSelection };

  useEffect(() => {
    if (!container.current) return;
    const language = isCodeFile(path) ? 'cpp' : path.endsWith('.md') ? 'markdown' : 'plaintext';

    let model = models.get(id);
    if (!model) {
      const uri = monaco.Uri.from({
        scheme: 'inmemory',
        authority: 'project',
        path: `/${id}`,
        query: new URLSearchParams({ file: path }).toString(),
      });
      model = monaco.editor.createModel(value, language, uri);
      models.set(id, model);
    }

    const options: monaco.editor.IStandaloneEditorConstructionOptions = {
      model,
      automaticLayout: true,
      theme: `codementor-${settings.theme}`,
      fontFamily: getComputedStyle(container.current).getPropertyValue('--code-font').trim(),
      fontSize: settings.fontSize,
      wordBasedSuggestions: settings.completionEnabled ? 'currentDocument' : 'off',
      quickSuggestions: settings.completionEnabled,
      suggestOnTriggerCharacters: settings.completionEnabled,
      minimap: { enabled: false },
      padding: { top: 10, bottom: 12 },
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      tabSize: 4,
      insertSpaces: true,
      renderWhitespace: 'selection',
      bracketPairColorization: { enabled: true },
      wordWrap: 'off',
      ariaLabel: `代码编辑器 ${path}`,
      fixedOverflowWidgets: true,
    };

    let originalModel: monaco.editor.ITextModel | undefined;
    let proposalModel: monaco.editor.ITextModel | undefined;
    let diffModel: monaco.editor.IDiffEditorViewModel | undefined;

    if (original !== undefined || proposal !== undefined) {
      originalModel = monaco.editor.createModel(original ?? value, language);
      if (proposal !== undefined) proposalModel = monaco.editor.createModel(proposal, language);
      const { model: _model, ...diffOptions } = options;
      diff.current = monaco.editor.createDiffEditor(container.current, {
        ...diffOptions,
        readOnly: proposal !== undefined,
        originalEditable: false,
        renderSideBySide,
        useInlineViewWhenSpaceIsLimited: false,
        renderSideBySideInlineBreakpoint: 0,
      });
      diffModel = diff.current.createViewModel({ original: originalModel, modified: proposalModel ?? model });
      diff.current.setModel(diffModel);
      editor.current = diff.current.getModifiedEditor();
      requestAnimationFrame(() => {
        diff.current?.getOriginalEditor().setScrollLeft(0);
        diff.current?.getModifiedEditor().setScrollLeft(0);
      });
    } else {
      editor.current = monaco.editor.create(container.current, options);
    }

    const active = editor.current;
    const previousState = viewStates.get(id);
    if (previousState && !diff.current) active.restoreViewState(previousState);

    const fileModel = model;
    let applyingSuggestion = false;

    handle.current = {
      command: name => {
        if (name === 'find') void active.getAction('actions.find')?.run();
        if (name === 'replace') void active.getAction('editor.action.startFindReplaceAction')?.run();
        if (name === 'undo') active.trigger('user', 'undo', null);
        if (name === 'redo') active.trigger('user', 'redo', null);
      },
      reveal: (line, column) => {
        active.setPosition({ lineNumber: line, column });
        active.revealLineInCenter(line);
        active.focus();
      },
      text: () => fileModel.getValue(),
      apply: (expected, replacement, queryId) => {
        if (fileModel.getValue() !== expected) return false;
        fileModel.pushStackElement();
        const before = fileModel.getAlternativeVersionId();
        applyingSuggestion = true;
        try {
          fileModel.pushEditOperations([], [{ range: fileModel.getFullModelRange(), text: replacement }], () => null);
        } finally {
          applyingSuggestion = false;
        }
        fileModel.pushStackElement();
        const versions = patchVersions.get(fileModel) ?? new Map<number, string>();
        versions.set(before, queryId);
        patchVersions.set(fileModel, versions);
        return true;
      },
    };

    const subscription = model.onDidChangeContent(event => {
      callbacks.current.onChange(fileModel.getValue());
      if (event.isUndoing) {
        const versions = patchVersions.get(fileModel);
        const version = fileModel.getAlternativeVersionId();
        const queryId = versions?.get(version);
        if (queryId) {
          versions?.delete(version);
          callbacks.current.onPatchUndo(queryId);
          return;
        }
      }
      if (!event.isFlush && !applyingSuggestion && language === 'cpp') {
        let inserted = 0;
        let deleted = 0;
        for (const change of event.changes) {
          inserted += change.text.length;
          deleted += change.rangeLength;
        }
        if (inserted || deleted) callbacks.current.onEdit(inserted, deleted);
      }
    });

    const cursor = active.onDidChangeCursorPosition(e =>
      callbacks.current.onPosition(e.position.lineNumber, e.position.column),
    );
    const attach =
      language === 'cpp' && !diff.current
        ? selectionAction(active, fileModel, path, code => callbacks.current.onAttachSelection(code))
        : undefined;

    // Opening a file from the tree must leave keyboard selection shortcuts inside the tree.
    if (!document.activeElement?.closest('.file-tree')) active.focus();

    return () => {
      attach?.();
      const state = active.saveViewState();
      if (state && !proposalModel) viewStates.set(id, state);
      subscription.dispose();
      cursor.dispose();
      if (diff.current) {
        diff.current.setModel(null);
        diff.current.dispose();
      } else {
        active.dispose();
      }
      // Cancel asynchronous diff work before disposing auxiliary models.
      diffModel?.dispose();
      originalModel?.dispose();
      proposalModel?.dispose();
      editor.current = null;
      diff.current = null;
      handle.current = null;
    };
    // A model is retained across tab switches; content and options update separately.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, original, proposal]);

  useEffect(() => {
    const model = models.get(id);
    if (model && model.getValue() !== value) model.setValue(value);
  }, [id, value]);

  useEffect(() => {
    configureCompletion(settings);
    monaco.editor.setTheme(`codementor-${settings.theme}`);
    const options = {
      fontSize: settings.fontSize,
      wordBasedSuggestions: settings.completionEnabled ? ('currentDocument' as const) : ('off' as const),
      quickSuggestions: settings.completionEnabled,
      suggestOnTriggerCharacters: settings.completionEnabled,
    };
    editor.current?.updateOptions(options);
    diff.current?.updateOptions({ ...options, renderSideBySide });
    if (diff.current) {
      requestAnimationFrame(() => {
        diff.current?.getOriginalEditor().setScrollLeft(0);
        diff.current?.getModifiedEditor().setScrollLeft(0);
      });
    }
  }, [id, settings.theme, settings.fontSize, settings.completionEnabled, original, proposal, renderSideBySide]);

  useEffect(() => {
    const model = models.get(id);
    if (!model) return;
    monaco.editor.setModelMarkers(
      model,
      'compiler',
      diagnostics
        .filter(d => d.file.toLowerCase() === path.toLowerCase())
        .map(d => ({
          startLineNumber: d.line,
          endLineNumber: d.line,
          startColumn: d.column,
          endColumn: d.column + 1,
          message: d.message,
          severity: toMarkerSeverity(d.severity),
        })),
    );
  }, [id, diagnostics, path, original]);

  useEffect(() => {
    const model = models.get(id);
    if (!model) return;
    monaco.editor.setModelMarkers(
      model,
      'clangd',
      liveDiagnostics
        .filter(issue => issue.file === path)
        .map(issue => ({
          startLineNumber: issue.line,
          startColumn: issue.column,
          endLineNumber: issue.endLine,
          endColumn: issue.endColumn,
          message: issue.message,
          source: 'clangd',
          severity: toMarkerSeverity(issue.severity),
        })),
    );
    return () => {
      if (!model.isDisposed()) monaco.editor.setModelMarkers(model, 'clangd', []);
    };
  }, [id, liveDiagnostics, path, original]);

  return <div className="monaco-host" ref={container} data-testid="code-editor" />;
}

function selectionAction(
  editor: monaco.editor.IStandaloneCodeEditor,
  model: monaco.editor.ITextModel,
  file: string,
  onAttach: (code: TutorCodeAttachment) => void,
) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'editor-ai-selection';
  button.textContent = '把选中内容加入 AI 对话';

  let position: monaco.editor.IOverlayWidgetPosition | null = null;
  const widget: monaco.editor.IOverlayWidget = {
    getId: () => 'codementor.attach-selection',
    getDomNode: () => button,
    getPosition: () => position,
  };

  const selected = () => {
    const range = editor.getSelection();
    return range && !range.isEmpty() ? range : undefined;
  };

  function layout() {
    const range = selected();
    const info = editor.getLayoutInfo();
    const row = range && editor.getScrolledVisiblePosition(range.getPosition());
    const visible = Boolean(row && row.top + row.height > 0 && row.top < info.height);
    button.hidden = !visible;
    position = visible && row
      ? {
          preference: {
            top: Math.max(4, Math.min(row.top, info.height - button.offsetHeight - 13)),
            left: Math.max(4, info.width - info.verticalScrollbarWidth - button.offsetWidth - 10),
          },
        }
      : null;
    editor.layoutOverlayWidget(widget);
  }

  button.onmousedown = event => event.preventDefault();
  button.onclick = () => {
    const range = selected();
    if (!range) return;
    const text = model.getValueInRange(range);
    if (text.trim()) onAttach({ file, text, line: range.startLineNumber });
  };

  editor.addOverlayWidget(widget);
  const listeners = [
    editor.onDidChangeCursorSelection(layout),
    editor.onDidScrollChange(layout),
    editor.onDidLayoutChange(layout),
  ];
  layout();

  return () => {
    listeners.forEach(listener => listener.dispose());
    editor.removeOverlayWidget(widget);
  };
}
