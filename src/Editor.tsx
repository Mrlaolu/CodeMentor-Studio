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
import type { Diagnostic, Settings } from '../shared/types';

(globalThis as typeof globalThis & { MonacoEnvironment: unknown }).MonacoEnvironment = { getWorker: () => new EditorWorker() };
monaco.editor.defineTheme('codementor-dark', {
  base: 'vs-dark', inherit: true,
  rules: [{ token: 'comment', foreground: '788794', fontStyle: 'italic' }, { token: 'keyword', foreground: 'C8A6E8' }, { token: 'string', foreground: 'C0D392' }, { token: 'number', foreground: 'E0B980' }],
  colors: { 'editor.background': '#171A20', 'editor.foreground': '#D9E0E8', 'editorLineNumber.foreground': '#56606F', 'editorLineNumber.activeForeground': '#A9B7CA', 'editor.lineHighlightBackground': '#1D222A', 'editor.selectionBackground': '#304B57', 'editorCursor.foreground': '#8ED9C5', 'editorIndentGuide.background1': '#29303A' },
});
monaco.languages.registerCompletionItemProvider('cpp', {
  provideCompletionItems(model, position) {
    const word = model.getWordUntilPosition(position);
    const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn };
    return { suggestions: [
      { label: 'cout', insertText: 'std::cout << ${1:value} << "\\n";', detail: '标准输出' },
      { label: 'cin', insertText: 'std::cin >> ${1:value};', detail: '标准输入' },
      { label: 'for', insertText: 'for (int ${1:i} = 0; ${1:i} < ${2:n}; ++${1:i}) {\n\t$0\n}', detail: '计数循环' },
      { label: 'main', insertText: 'int main() {\n\t$0\n\treturn 0;\n}', detail: '程序入口' },
      { label: 'if', insertText: 'if (${1:condition}) {\n\t$0\n}', detail: '条件判断' },
    ].map(s => ({ ...s, kind: monaco.languages.CompletionItemKind.Snippet, insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet, range })) };
  },
});
const models = new Map<string, monaco.editor.ITextModel>();
const viewStates = new Map<string, monaco.editor.ICodeEditorViewState>();
export function disposeModels(keep: string[]) { for (const [key, model] of models) if (!keep.includes(key)) { model.dispose(); models.delete(key); viewStates.delete(key); } }
export type EditorHandle = { command: (name: string) => void; reveal: (line: number, column: number) => void };
export default function Editor({ id, path, value, settings, diagnostics, original, onChange, onPosition, handle }: {
  id: string; path: string; value: string; settings: Settings; diagnostics: Diagnostic[]; original?: string;
  onChange: (value: string) => void; onPosition: (line: number, column: number) => void; handle: React.RefObject<EditorHandle | null>;
}) {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const diff = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const onChangeRef = useRef(onChange); onChangeRef.current = onChange;
  const onPositionRef = useRef(onPosition); onPositionRef.current = onPosition;
  useEffect(() => {
    if (!container.current) return;
    const language = /\.(c|cpp|cc|cxx|h|hpp)$/i.test(path) ? 'cpp' : path.endsWith('.md') ? 'markdown' : 'plaintext';
    let model = models.get(id);
    if (!model) { model = monaco.editor.createModel(value, language, monaco.Uri.parse(`inmemory://project/${encodeURIComponent(id)}`)); models.set(id, model); }
    const options: monaco.editor.IStandaloneEditorConstructionOptions = { model, automaticLayout: true, fontFamily: 'Consolas, "Cascadia Code", monospace', fontSize: settings.fontSize, lineHeight: 24, minimap: { enabled: false }, padding: { top: 20, bottom: 20 }, scrollBeyondLastLine: false, smoothScrolling: true, tabSize: 4, insertSpaces: true, renderWhitespace: 'selection', bracketPairColorization: { enabled: true }, wordWrap: 'off', ariaLabel: `代码编辑器 ${path}`, fixedOverflowWidgets: true };
    let originalModel: monaco.editor.ITextModel | undefined;
    let diffModel: monaco.editor.IDiffEditorViewModel | undefined;
    if (original !== undefined) {
      originalModel = monaco.editor.createModel(original, language);
      const { model: _model, ...diffOptions } = options;
      diff.current = monaco.editor.createDiffEditor(container.current, { ...diffOptions, readOnly: false, originalEditable: false, renderSideBySide: true, renderSideBySideInlineBreakpoint: 0 });
      diffModel = diff.current.createViewModel({ original: originalModel, modified: model });
      diff.current.setModel(diffModel);
      editor.current = diff.current.getModifiedEditor();
    } else editor.current = monaco.editor.create(container.current, options);
    const active = editor.current;
    const previous = viewStates.get(id); if (previous) active.restoreViewState(previous);
    handle.current = {
      command: name => { if (name === 'find') void active.getAction('actions.find')?.run(); if (name === 'replace') void active.getAction('editor.action.startFindReplaceAction')?.run(); if (name === 'undo') active.trigger('user', 'undo', null); if (name === 'redo') active.trigger('user', 'redo', null); },
      reveal: (line, column) => { active.setPosition({ lineNumber: line, column }); active.revealLineInCenter(line); active.focus(); },
    };
    const subscription = model.onDidChangeContent(() => onChangeRef.current(model!.getValue()));
    const cursor = active.onDidChangeCursorPosition(e => onPositionRef.current(e.position.lineNumber, e.position.column));
    active.focus();
    return () => {
      const state = active.saveViewState(); if (state) viewStates.set(id, state);
      subscription.dispose(); cursor.dispose();
      if (diff.current) { diff.current.setModel(null); diff.current.dispose(); } else active.dispose();
      // Cancel asynchronous diff work before disposing the original text model.
      diffModel?.dispose(); originalModel?.dispose();
      editor.current = null; diff.current = null; handle.current = null;
    };
    // A model is retained across tab switches; content and options update separately.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, original]);
  useEffect(() => { const model = models.get(id); if (model && model.getValue() !== value) model.setValue(value); }, [id, value]);
  useEffect(() => { monaco.editor.setTheme(settings.theme === 'dark' ? 'codementor-dark' : 'vs'); editor.current?.updateOptions({ fontSize: settings.fontSize }); }, [id, settings.theme, settings.fontSize, original]);
  useEffect(() => {
    const model = models.get(id); if (!model) return;
    monaco.editor.setModelMarkers(model, 'compiler', diagnostics.filter(d => d.file.toLowerCase() === path.toLowerCase()).map(d => ({ startLineNumber: d.line, endLineNumber: d.line, startColumn: d.column, endColumn: d.column + 1, message: d.message, severity: d.severity === 'error' ? monaco.MarkerSeverity.Error : d.severity === 'warning' ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Info })));
  }, [id, diagnostics, path, original]);
  return <div className="monaco-host" ref={container} data-testid="code-editor" />;
}
