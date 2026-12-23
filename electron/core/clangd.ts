import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isCodeFile, isCSource } from '../../shared/files';
import type { CompletionItem, CompletionRequest, CompletionStatus, LiveDiagnostic, Settings } from '../../shared/types';
import { detectCompilers } from './runner';
import type { Workspace } from './workspace';

interface PendingRequest {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

type SourceText = Pick<CompletionRequest, 'file' | 'content'>;

interface OpenDocument extends SourceText {
  uri: string;
  version: number;
  diagnostics?: LiveDiagnostic[];
  listeners: Set<(value: LiveDiagnostic[]) => void>;
}

const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
const MAX_LSP_BUFFER_BYTES = 16 * 1024 * 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const INTERACTIVE_TIMEOUT_MS = 8_000;
const MAX_DIAGNOSTICS = 200;
const MAX_COMPLETIONS = 150;

/** A narrowly scoped LSP client; renderer cannot issue arbitrary server methods/commands. */
export class ClangdService {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = Buffer.alloc(0);
  private sequence = 0;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly documents = new Map<string, OpenDocument>();
  private initialized: Promise<void> | null = null;
  private root = '';
  private generation = 0;
  private compilerPaths = { cpp: 'clang++', c: 'clang' };
  private status: CompletionStatus = { state: 'starting', path: '', message: '打开 C/C++ 文件后启动 clangd' };

  constructor(private readonly bundledPath: string) {}

  async getStatus(settings: Settings): Promise<CompletionStatus> {
    if (!settings.completionEnabled) {
      return { state: 'disabled', path: '', message: '代码补全已关闭' };
    }
    const executable = settings.clangdPath || this.bundledPath;
    const exists = await fs.stat(executable).then(stat => stat.isFile(), () => false);
    if (!exists) {
      return { state: 'missing', path: executable, message: '未找到 clangd，请在补全模块中选择 clangd.exe' };
    }
    return { ...this.status, path: executable };
  }

  stop(): void {
    this.generation++;
    for (const document of this.documents.values()) this.publish(document, []);
    const child = this.child;
    this.child = null;
    this.initialized = null;
    this.documents.clear();
    this.root = '';
    this.buffer = Buffer.alloc(0);

    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('补全服务已重启'));
    }
    this.pending.clear();

    if (child) {
      child.stdin.destroy();
      child.kill();
    }
    this.status = { state: 'starting', path: '', message: '打开 C/C++ 文件后启动 clangd' };
  }

  private send(message: unknown): void {
    if (!this.child?.stdin.writable) throw new Error('clangd 未运行');
    const body = Buffer.from(JSON.stringify(message));
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`);
    this.child.stdin.write(Buffer.concat([header, body]));
  }

  private notify(method: string, params: unknown): void {
    this.send({ jsonrpc: '2.0', method, params });
  }

  private request<T = unknown>(method: string, params: unknown, timeout = DEFAULT_REQUEST_TIMEOUT_MS): Promise<T> {
    const id = ++this.sequence;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`clangd 响应超时：${method}`));
      }, timeout);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      try {
        this.send({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  private accept(data: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, data]);
    if (this.buffer.length > MAX_LSP_BUFFER_BYTES) {
      this.stop();
      return;
    }

    while (true) {
      const boundary = this.buffer.indexOf('\r\n\r\n');
      if (boundary < 0) return;
      const match = /Content-Length:\s*(\d+)/i.exec(this.buffer.subarray(0, boundary).toString());
      if (!match) {
        this.stop();
        return;
      }
      const length = Number(match[1]);
      if (length > MAX_LSP_BUFFER_BYTES) {
        this.stop();
        return;
      }
      if (this.buffer.length < boundary + 4 + length) return;

      const raw = this.buffer.subarray(boundary + 4, boundary + 4 + length);
      this.buffer = this.buffer.subarray(boundary + 4 + length);

      let message: Record<string, any>;
      try {
        message = JSON.parse(raw.toString('utf8'));
      } catch {
        continue;
      }
      this.handleMessage(message);
    }
  }

  private handleMessage(message: Record<string, any>): void {
    if (message.method && message.id !== undefined) {
      const result = message.method === 'workspace/configuration' ? (message.params?.items ?? []).map(() => null) : null;
      this.send({ jsonrpc: '2.0', id: message.id, result });
      return;
    }

    if (message.id !== undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
      return;
    }

    if (message.method === 'textDocument/publishDiagnostics') {
      this.handleDiagnosticsNotification(message.params);
    }
  }

  private handleDiagnosticsNotification(report: any): void {
    const document = this.documents.get(report?.uri);
    if (!document || report.version !== document.version || !Array.isArray(report.diagnostics)) return;

    const diagnostics: LiveDiagnostic[] = [];
    for (const issue of report.diagnostics.slice(0, MAX_DIAGNOSTICS)) {
      const { start, end } = issue.range ?? {};
      if (
        !Number.isInteger(start?.line) ||
        !Number.isInteger(start?.character) ||
        !Number.isInteger(end?.line) ||
        !Number.isInteger(end?.character) ||
        typeof issue.message !== 'string'
      ) {
        continue;
      }
      diagnostics.push({
        file: document.file,
        line: start.line + 1,
        column: start.character + 1,
        endLine: end.line + 1,
        endColumn: end.character + 1,
        severity: issue.severity === 1 ? 'error' : issue.severity === 2 ? 'warning' : 'note',
        message: issue.message.slice(0, 1500),
      });
    }
    this.publish(document, diagnostics);
  }

  private async start(workspace: Workspace, settings: Settings): Promise<void> {
    if (this.root !== workspace.root) {
      this.stop();
      this.root = workspace.root;
    }
    if (this.initialized) return this.initialized;

    const generation = this.generation;
    const executable = settings.clangdPath || this.bundledPath;

    this.initialized = (async () => {
      await fs.access(executable);
      const compilers = await detectCompilers(settings);
      this.compilerPaths = { cpp: compilers.cpp?.path ?? 'clang++', c: compilers.c?.path ?? 'clang' };
      if (generation !== this.generation) throw new Error('补全启动已取消');

      const drivers = [compilers.cpp?.path, compilers.c?.path]
        .filter((p): p is string => Boolean(p))
        .map(p => p.replace(/\\/g, '/'));
      const debugMode = process.env.CODEMENTOR_CLANGD_DEBUG === '1';
      const args = [
        '--background-index=false',
        '--enable-config=false',
        '--clang-tidy=false',
        '--header-insertion=never',
        '--pch-storage=memory',
        '--completion-parse=always',
        debugMode ? '--log=verbose' : '--log=error',
        ...(drivers.length ? [`--query-driver=${drivers.join(',')}`] : []),
      ];

      const child = spawn(executable, args, { cwd: workspace.root, windowsHide: true, shell: false, stdio: 'pipe' });
      this.child = child;
      this.status = { state: 'starting', path: executable, message: 'clangd 正在启动' };

      child.stdout.on('data', (data: Buffer) => {
        if (this.child === child) this.accept(data);
      });
      child.stderr.on('data', data => {
        if (debugMode) process.stderr.write(data);
      });
      child.stdin.on('error', () => {});

      const onFailure = (error: Error) => {
        if (this.child !== child) return;
        this.stop();
        this.status = { state: 'error', path: executable, message: error.message };
      };
      child.on('error', onFailure);
      child.on('exit', () => onFailure(new Error('clangd 已退出，可重新启用补全模块')));

      const init = await this.request<{ capabilities?: { positionEncoding?: string } }>('initialize', {
        processId: process.pid,
        rootUri: pathToFileURL(workspace.root).href,
        capabilities: {
          general: { positionEncodings: ['utf-16'] },
          textDocument: {
            completion: { completionItem: { snippetSupport: true, insertReplaceSupport: true } },
            synchronization: { didSave: false },
            publishDiagnostics: { versionSupport: true },
          },
        },
        initializationOptions: { fallbackFlags: [`-I${workspace.root}`] },
      });

      if (init?.capabilities?.positionEncoding && init.capabilities.positionEncoding !== 'utf-16') {
        throw new Error('clangd 未协商 UTF-16 位置编码');
      }
      this.notify('initialized', {});
      this.status = { state: 'ready', path: executable, message: 'clangd 语义补全已就绪' };
    })().catch(error => {
      if (generation === this.generation) {
        this.stop();
        this.status = { state: 'error', path: executable, message: (error as Error).message };
      }
      throw error;
    });

    return this.initialized;
  }

  private publish(document: OpenDocument, diagnostics: LiveDiagnostic[]): void {
    document.diagnostics = diagnostics;
    for (const listener of document.listeners) listener(diagnostics);
    document.listeners.clear();
  }

  private validateSource(input: SourceText): void {
    if (
      !input ||
      typeof input.file !== 'string' ||
      typeof input.content !== 'string' ||
      Buffer.byteLength(input.content) > MAX_DOCUMENT_BYTES
    ) {
      throw new Error('无效的 C/C++ 文档。');
    }
  }

  private async syncDocument(workspace: Workspace, settings: Settings, input: SourceText, wantDiagnostics: boolean) {
    const absolute = await workspace.resolve(input.file);
    await this.start(workspace, settings);
    const uri = pathToFileURL(absolute).href;
    const previous = this.documents.get(uri);
    if (previous?.content === input.content) return previous;

    const version = (previous?.version ?? 0) + 1;
    const document: OpenDocument = { file: input.file, content: input.content, uri, version, listeners: new Set() };
    this.documents.set(uri, document);

    if (previous) {
      this.publish(previous, []);
      this.notify('textDocument/didChange', {
        textDocument: { uri, version },
        contentChanges: [{ text: input.content }],
        ...(wantDiagnostics ? { wantDiagnostics: true } : {}),
      });
    } else {
      const isC = isCSource(input.file);
      const command = [
        isC ? this.compilerPaths.c : this.compilerPaths.cpp,
        '-x',
        isC ? 'c' : 'c++',
        `-std=${isC ? settings.cStandard ?? 'c11' : settings.standard}`,
        '-Wall',
        '-Wextra',
        '-I',
        workspace.root,
        absolute,
      ];
      this.notify('workspace/didChangeConfiguration', {
        settings: {
          compilationDatabaseChanges: {
            [absolute.replace(/\\/g, '/')]: {
              workingDirectory: workspace.root.replace(/\\/g, '/'),
              compilationCommand: command.map(value => value.replace(/\\/g, '/')),
            },
          },
        },
      });
      this.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: isC ? 'c' : 'cpp', version, text: input.content },
      });
    }
    return document;
  }

  async diagnose(workspace: Workspace, settings: Settings, input: SourceText): Promise<LiveDiagnostic[]> {
    if (!settings.completionEnabled) return [];
    this.validateSource(input);
    if (!isCodeFile(input.file)) return [];
    const document = await this.syncDocument(workspace, settings, input, true);
    if (document.diagnostics) return document.diagnostics;

    return new Promise(resolve => {
      const timer = setTimeout(() => {
        document.listeners.delete(done);
        resolve([]);
      }, INTERACTIVE_TIMEOUT_MS);
      const done = (diagnostics: LiveDiagnostic[]) => {
        clearTimeout(timer);
        resolve(diagnostics);
      };
      document.listeners.add(done);
    });
  }

  async complete(workspace: Workspace, settings: Settings, input: CompletionRequest): Promise<CompletionItem[]> {
    if (!settings.completionEnabled) return [];
    this.validateSource(input);
    if (!isCodeFile(input.file)) return [];

    const lines = input.content.split(/\r?\n/);
    if (
      !Number.isInteger(input.line) ||
      !Number.isInteger(input.column) ||
      input.line < 1 ||
      input.column < 1 ||
      input.line > lines.length ||
      input.column > lines[input.line - 1].length + 1
    ) {
      throw new Error('补全位置超出文档');
    }

    const { uri } = await this.syncDocument(workspace, settings, input, false);
    const response = await this.request<any>(
      'textDocument/completion',
      {
        textDocument: { uri },
        position: { line: input.line - 1, character: input.column - 1 },
        context: { triggerKind: 1 },
      },
      INTERACTIVE_TIMEOUT_MS,
    );

    const items = Array.isArray(response) ? response : response?.items ?? [];
    return items.slice(0, MAX_COMPLETIONS).map((item: any): CompletionItem => {
      const edit = item.textEdit;
      const range = edit?.replace ?? edit?.range;
      return {
        label: String(item.label),
        insertText: String(edit?.newText ?? item.insertText ?? item.label),
        detail: item.detail ?? 'clangd',
        kind: item.kind,
        snippet: item.insertTextFormat === 2,
        sortText: item.sortText,
        ...(range
          ? {
              range: {
                startLineNumber: range.start.line + 1,
                startColumn: range.start.character + 1,
                endLineNumber: range.end.line + 1,
                endColumn: range.end.character + 1,
              },
            }
          : {}),
      };
    });
  }
}
