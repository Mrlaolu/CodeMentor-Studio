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
import type { Diagnostic, LiveDiagnostic, Settings, TutorCodeAttachment } from '../shared/types';
import {configureCompletion} from './completion';

(globalThis as typeof globalThis & { MonacoEnvironment: unknown }).MonacoEnvironment = { getWorker: () => new EditorWorker() };
monaco.editor.defineTheme('codementor-dark', {
  base: 'vs-dark', inherit: true,
  rules: [{ token: 'comment', foreground: '788794', fontStyle: 'italic' }, { token: 'keyword', foreground: 'C8A6E8' }, { token: 'string', foreground: 'C0D392' }, { token: 'number', foreground: 'E0B980' }],
  colors: { 'editor.background': '#191C23', 'editor.foreground': '#D9E0E8', 'editorLineNumber.foreground': '#8693A6', 'editorLineNumber.activeForeground': '#DFE7F4', 'editor.lineHighlightBackground': '#232935', 'editor.selectionBackground': '#365381', 'editorCursor.foreground': '#9CBFFF', 'editorIndentGuide.background1': '#353D4A' },
});
monaco.editor.defineTheme('codementor-light', {
  base: 'vs',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '476C57' },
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
    'editor.lineHighlightBackground': '#F2F6FC',
    'editor.lineHighlightBorder': '#F2F6FC',
    'editor.selectionBackground': '#CDE0FF',
    'editor.inactiveSelectionBackground': '#E1EBFB',
    'editorCursor.foreground': '#1D5FCF',
    'editorIndentGuide.background1': '#DFE4EB',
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
export const setEditorTheme = (theme: Settings['theme']) => monaco.editor.setTheme(`codementor-${theme}`);
const viewStates = new Map<string, monaco.editor.ICodeEditorViewState>();
export function disposeModels(keep: string[]) { for (const [key, model] of models) if (!keep.includes(key)) { model.dispose(); models.delete(key); viewStates.delete(key); } }
// Monaco retains the model across diff/normal view switches. Its alternative
// version returns to the saved value on undo, unlike a text comparison.
const patchVersions = new WeakMap<monaco.editor.ITextModel, Map<number,string>>();
export type EditorHandle = {
  command: (name: string) => void;
  reveal: (line: number, column: number) => void;
  text: () => string;
  apply: (expected: string, replacement: string, queryId:string) => boolean;
};
export default function Editor({ id, path, value, settings, diagnostics, liveDiagnostics, original, proposal, onChange, onEdit, onPatchUndo, onPosition, onAttachSelection, handle }: {
  id: string; path: string; value: string; settings: Settings; diagnostics: Diagnostic[]; liveDiagnostics: LiveDiagnostic[]; original?: string; proposal?: string;
  onChange: (value: string) => void; onPosition: (line: number, column: number) => void; handle: React.RefObject<EditorHandle | null>;
  onAttachSelection: (code: TutorCodeAttachment) => void;
  onPatchUndo: (queryId:string)=>void;
  onEdit: (inserted: number, deleted: number) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const diff = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const onChangeRef = useRef(onChange); onChangeRef.current = onChange;
  const undoRef = useRef(onPatchUndo); undoRef.current = onPatchUndo;
  const editRef = useRef(onEdit); editRef.current = onEdit;
  const onPositionRef = useRef(onPosition); onPositionRef.current = onPosition;
  const attachRef = useRef(onAttachSelection); attachRef.current = onAttachSelection;
  useEffect(() => {
    if (!container.current) return;
    const language = /\.(c|cpp|cc|cxx|h|hpp)$/i.test(path) ? 'cpp' : path.endsWith('.md') ? 'markdown' : 'plaintext';
    let model = models.get(id);
    if (!model) { model = monaco.editor.createModel(value, language, monaco.Uri.from({scheme:'inmemory',authority:'project',path:'/'+id,query:new URLSearchParams({file:path}).toString()})); models.set(id, model); }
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
      diff.current = monaco.editor.createDiffEditor(container.current, { ...diffOptions, readOnly: proposal !== undefined, originalEditable: false, renderSideBySide: true, renderSideBySideInlineBreakpoint: 0 });
      diffModel = diff.current.createViewModel({ original: originalModel, modified: proposalModel ?? model });
      diff.current.setModel(diffModel);
      editor.current = diff.current.getModifiedEditor();
    } else editor.current = monaco.editor.create(container.current, options);
    const active = editor.current;
    const previous = viewStates.get(id); if (previous) active.restoreViewState(previous);
    const fileModel = model;
    let applyingSuggestion = false;
    handle.current = {
      command: name => { if (name === 'find') void active.getAction('actions.find')?.run(); if (name === 'replace') void active.getAction('editor.action.startFindReplaceAction')?.run(); if (name === 'undo') active.trigger('user', 'undo', null); if (name === 'redo') active.trigger('user', 'redo', null); },
      reveal: (line, column) => { active.setPosition({ lineNumber: line, column }); active.revealLineInCenter(line); active.focus(); },
      text: () => fileModel.getValue(),
      apply: (expected, replacement, queryId) => {
        if (fileModel.getValue() !== expected) return false;
        fileModel.pushStackElement();
        const before = fileModel.getAlternativeVersionId();
        applyingSuggestion = true;
        try { fileModel.pushEditOperations([], [{ range: fileModel.getFullModelRange(), text: replacement }], () => null); }
        finally { applyingSuggestion = false; }
        fileModel.pushStackElement();
        const versions = patchVersions.get(fileModel) ?? new Map<number,string>();
        versions.set(before, queryId);
        patchVersions.set(fileModel,versions);
        return true;
      },
    };
    const subscription = model.onDidChangeContent(event => {
      onChangeRef.current(fileModel.getValue());
      if (event.isUndoing) {
        const versions = patchVersions.get(fileModel);
        const version = fileModel.getAlternativeVersionId();
        const queryId = versions?.get(version);
        if (queryId) {
          versions?.delete(version);
          undoRef.current(queryId);
          return;
        }
      }
      if (!event.isFlush && !applyingSuggestion && language === 'cpp') {
        let inserted = 0, deleted = 0;
        for (const change of event.changes) { inserted += change.text.length; deleted += change.rangeLength; }
        if (inserted || deleted) editRef.current(inserted, deleted);
      }
    });
    const cursor = active.onDidChangeCursorPosition(e => onPositionRef.current(e.position.lineNumber, e.position.column));
    const attach = language === 'cpp' && !diff.current ? selectionAction(active, fileModel, path, code => attachRef.current(code)) : undefined;
    // Opening a file from the tree must leave its selection shortcuts in the tree.
    if (!document.activeElement?.closest('.file-tree')) active.focus();
    return () => {
      attach?.();
      const state = active.saveViewState(); if (state && !proposalModel) viewStates.set(id, state);
      subscription.dispose(); cursor.dispose();
      if (diff.current) { diff.current.setModel(null); diff.current.dispose(); } else active.dispose();
      // Cancel asynchronous diff work before disposing the original text model.
      diffModel?.dispose(); originalModel?.dispose(); proposalModel?.dispose();
      editor.current = null; diff.current = null; handle.current = null;
    };
    // A model is retained across tab switches; content and options update separately.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, original, proposal]);
  useEffect(() => { const model = models.get(id); if (model && model.getValue() !== value) model.setValue(value); }, [id, value]);
  useEffect(() => {
    configureCompletion(settings);
    monaco.editor.setTheme(`codementor-${settings.theme}`);
    const options={fontSize:settings.fontSize,wordBasedSuggestions:settings.completionEnabled?'currentDocument' as const:'off' as const,quickSuggestions:settings.completionEnabled,suggestOnTriggerCharacters:settings.completionEnabled};
    editor.current?.updateOptions(options);diff.current?.updateOptions(options);
  }, [id, settings.theme, settings.fontSize,settings.completionEnabled, original, proposal]);
  useEffect(() => {
    const model = models.get(id); if (!model) return;
    monaco.editor.setModelMarkers(model, 'compiler', diagnostics.filter(d => d.file.toLowerCase() === path.toLowerCase()).map(d => ({ startLineNumber: d.line, endLineNumber: d.line, startColumn: d.column, endColumn: d.column + 1, message: d.message, severity: d.severity === 'error' ? monaco.MarkerSeverity.Error : d.severity === 'warning' ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Info })));
  }, [id, diagnostics, path, original]);
  useEffect(() => {
    const model = models.get(id);
    if (!model) return;
    monaco.editor.setModelMarkers(model, 'clangd', liveDiagnostics.filter(issue => issue.file === path).map(issue => ({
      startLineNumber: issue.line,
      startColumn: issue.column,
      endLineNumber: issue.endLine,
      endColumn: issue.endColumn,
      message: issue.message,
      source: 'clangd',
      severity: issue.severity === 'error' ? monaco.MarkerSeverity.Error : issue.severity === 'warning' ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Info,
    })));
    return () => {
      if (!model.isDisposed()) monaco.editor.setModelMarkers(model, 'clangd', []);
    };
  }, [id, liveDiagnostics, path, original]);
  return <div className="monaco-host" ref={container} data-testid="code-editor" />;
}

function selectionAction(editor: monaco.editor.IStandaloneCodeEditor, model: monaco.editor.ITextModel, file: string,
  onAttach: (code: TutorCodeAttachment) => void) {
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
    const visible = row && row.top + row.height > 0 && row.top < info.height;
    button.hidden = !visible;
    position = visible ? {
      preference: {
        top: Math.max(4, Math.min(row.top, info.height - button.offsetHeight - 13)),
        left: Math.max(4, info.width - info.verticalScrollbarWidth - button.offsetWidth - 10),
      },
    } : null;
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
  const listeners = [editor.onDidChangeCursorSelection(layout), editor.onDidScrollChange(layout), editor.onDidLayoutChange(layout)];
  layout();
  return () => {
    listeners.forEach(listener => listener.dispose());
    editor.removeOverlayWidget(widget);
  };
}
