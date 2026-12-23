import { createHash, randomUUID } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { isCompilableSource } from '../../shared/files';
import type { FileData, FileEntry, Snapshot } from '../../shared/types';

export const hashText = (text: string) => createHash('sha256').update(text).digest('hex');

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TREE_ENTRIES = 3000;
const MAX_TREE_DEPTH = 12;
const MAX_SNAPSHOTS = 30;
const EXCLUDED_NAMES = new Set(['.git', '.codementor', 'node_modules', 'build', 'dist', '.idea']);
const RESERVED_WIN_NAME_RE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
const BINARY_ARTIFACT_RE = /\.(exe|dll|o|obj|a|lib|pdb)$/i;

async function copyFolderContents(from: string, to: string): Promise<void> {
  for (const name of await fs.readdir(from)) {
    if (EXCLUDED_NAMES.has(name.toLowerCase())) continue;
    const source = path.join(from, name);
    const target = path.join(to, name);
    const entry = await fs.lstat(source);
    if (entry.isDirectory()) {
      await fs.mkdir(target);
      await copyFolderContents(source, target);
    } else if (entry.isFile()) {
      await fs.copyFile(source, target, constants.COPYFILE_EXCL);
    }
  }
}

export class Workspace {
  private constructor(
    public readonly root: string,
    private readonly historyRoot: string,
  ) {}

  static async open(root: string, dataRoot: string): Promise<Workspace> {
    const resolved = await fs.realpath(root);
    if (!(await fs.stat(resolved)).isDirectory()) throw new Error('请选择一个工程文件夹。');
    return new Workspace(resolved, path.join(dataRoot, 'history', hashText(resolved)));
  }

  private relativeParts(input: string): string[] {
    if (typeof input !== 'string' || !input || input.length > 1000 || path.isAbsolute(input) || /[\x00-\x1f:]/.test(input)) {
      throw new Error('无效的工程相对路径。');
    }
    const parts = input.replace(/\\/g, '/').split('/');
    const invalid = parts.some(
      p =>
        !p ||
        p === '.' ||
        p === '..' ||
        /[<>"|?*]/.test(p) ||
        /[. ]$/.test(p) ||
        RESERVED_WIN_NAME_RE.test(p) ||
        EXCLUDED_NAMES.has(p.toLowerCase()),
    );
    if (invalid) throw new Error('路径包含受保护目录或无效名称。');
    return parts;
  }

  async resolve(input: string, mayCreate = false): Promise<string> {
    const parts = this.relativeParts(input);
    let current = this.root;
    for (let i = 0; i < parts.length; i++) {
      current = path.join(current, parts[i]);
      try {
        const stat = await fs.lstat(current);
        if (stat.isSymbolicLink()) throw new Error('不允许通过符号链接访问工程文件。');
        const real = await fs.realpath(current);
        const rel = path.relative(this.root, real);
        if (rel.startsWith(`..${path.sep}`) || rel === '..' || path.isAbsolute(rel)) {
          throw new Error('文件超出了已授权的工程目录。');
        }
      } catch (error) {
        if (mayCreate && i === parts.length - 1 && (error as NodeJS.ErrnoException).code === 'ENOENT') {
          return current;
        }
        throw error;
      }
    }
    return current;
  }

  async tree(): Promise<FileEntry[]> {
    let count = 0;
    const walk = async (base: string, depth: number): Promise<FileEntry[]> => {
      if (depth > MAX_TREE_DEPTH) return [];
      const entries = await fs.readdir(base, { withFileTypes: true });
      const output: FileEntry[] = [];
      entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));

      for (const entry of entries) {
        if (EXCLUDED_NAMES.has(entry.name.toLowerCase()) || entry.isSymbolicLink() || BINARY_ARTIFACT_RE.test(entry.name)) {
          continue;
        }
        if (++count > MAX_TREE_ENTRIES) throw new Error('工程文件过多（上限 3000），请打开更小的目录。');
        const absolute = path.join(base, entry.name);
        const relative = path.relative(this.root, absolute).split(path.sep).join('/');
        output.push({
          name: entry.name,
          path: relative,
          directory: entry.isDirectory(),
          ...(entry.isDirectory() ? { children: await walk(absolute, depth + 1) } : {}),
        });
      }
      return output;
    };
    return walk(this.root, 0);
  }

  async read(input: string): Promise<FileData> {
    const absolute = await this.resolve(input);
    const stat = await fs.stat(absolute);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) throw new Error('仅支持 2 MB 以内的文本文件。');
    const buffer = await fs.readFile(absolute);
    if (buffer.includes(0)) throw new Error('这是二进制文件，不能作为代码打开。');

    let content: string;
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      throw new Error('文件不是 UTF-8 编码，请先转换编码，避免损坏原内容。');
    }
    return { path: input, content, hash: hashText(content) };
  }

  async save(input: string, content: string, expectedHash: string): Promise<FileData> {
    if (typeof content !== 'string' || Buffer.byteLength(content) > MAX_FILE_BYTES) {
      throw new Error('文件超过 2 MB 上限。');
    }
    const absolute = await this.resolve(input);
    const previous = await this.read(input);
    if (previous.hash !== expectedHash) {
      throw new Error('文件已被外部程序修改。请先重新载入或将编辑内容另存为，避免覆盖。');
    }
    if (previous.content === content) return previous;

    await this.snapshot(input, previous.content);
    const temporary = path.join(path.dirname(absolute), `.codementor-save-${randomUUID()}.tmp`);
    try {
      await fs.writeFile(temporary, content, { flag: 'wx' });
      // Re-check after awaiting snapshot/temp-write before replacing the original.
      if ((await this.read(input)).hash !== expectedHash) {
        throw new Error('保存期间检测到外部修改，请重新载入或另存为。');
      }
      await fs.rename(temporary, absolute);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
    await this.snapshot(input, content);
    return { path: input, content, hash: hashText(content) };
  }

  async create(input: string, directory: boolean): Promise<void> {
    const absolute = await this.resolve(input, true);
    if (directory) await fs.mkdir(absolute);
    else await fs.writeFile(absolute, '', { flag: 'wx' });
  }

  async rename(input: string, target: string): Promise<void> {
    const from = await this.resolve(input);
    const to = await this.resolve(target, true);
    if (from === to) return;
    const exists = await fs.lstat(to).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return false;
        throw error;
      },
    );
    if (exists) throw new Error('目标名称已经存在。');
    await fs.rename(from, to);
  }

  async copy(input: string, directory: string): Promise<string> {
    if (typeof directory !== 'string') throw new Error('无效的粘贴位置。');
    const from = await this.resolve(input);
    const parent = directory === '' ? this.root : await this.resolve(directory);
    if (!(await fs.stat(parent)).isDirectory()) throw new Error('请选择要粘贴到的文件夹。');
    const source = await fs.lstat(from);
    if (!source.isFile() && !source.isDirectory()) throw new Error('只能复制普通文件和文件夹。');

    const folder = source.isDirectory();
    const relativeParent = path.relative(from, parent);
    if (
      folder &&
      (!relativeParent ||
        (!path.isAbsolute(relativeParent) && relativeParent !== '..' && !relativeParent.startsWith(`..${path.sep}`)))
    ) {
      throw new Error('不能将文件夹粘贴到自己或其子文件夹中。');
    }

    const base = path.basename(from);
    const extension = folder ? '' : path.extname(base);
    const stem = path.basename(base, extension);

    for (let attempt = 0; ; attempt++) {
      const suffix = attempt === 0 ? '' : attempt === 1 ? ' - 副本' : ` - 副本 ${attempt}`;
      const name = stem + suffix + extension;
      const copied = directory ? `${directory.replace(/\\/g, '/')}/${name}` : name;
      this.relativeParts(copied);
      const target = path.join(parent, name);
      try {
        if (folder) await fs.mkdir(target);
        else await fs.copyFile(from, target, constants.COPYFILE_EXCL);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw error;
      }

      if (folder) {
        try {
          await copyFolderContents(from, target);
        } catch (error) {
          await this.resolve(copied)
            .then(absolute => fs.rm(absolute, { recursive: true, force: true }))
            .catch(() => {});
          throw error;
        }
      }
      return copied;
    }
  }

  async history(input: string): Promise<Snapshot[]> {
    await this.resolve(input);
    const dir = path.join(this.historyRoot, hashText(input));
    const files = await fs.readdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const snapshots = await Promise.all(
      files.filter(f => f.endsWith('.json')).map(async f => JSON.parse(await fs.readFile(path.join(dir, f), 'utf8')) as Snapshot),
    );
    return snapshots.sort((a, b) => b.time.localeCompare(a.time));
  }

  private async snapshot(input: string, content: string): Promise<void> {
    const dir = path.join(this.historyRoot, hashText(input));
    await fs.mkdir(dir, { recursive: true });
    const hash = hashText(content);
    const existing = await this.history(input);
    if (existing[0]?.hash === hash) return;
    const value: Snapshot = { id: randomUUID(), time: new Date().toISOString(), hash, content };
    await fs.writeFile(path.join(dir, `${value.id}.json`), JSON.stringify(value));
    for (const old of existing.slice(MAX_SNAPSHOTS - 1)) {
      await fs.rm(path.join(dir, `${old.id}.json`), { force: true });
    }
  }

  async sources(mode: 'file' | 'project', file: string): Promise<string[]> {
    if (!isCompilableSource(file)) throw new Error('请先选择一个 C/C++ 源文件。');
    if (mode === 'file') return [await this.resolve(file)];
    const found: string[] = [];
    const visit = (entries: FileEntry[]) => {
      for (const entry of entries) {
        if (entry.directory) visit(entry.children ?? []);
        else if (isCompilableSource(entry.path)) found.push(entry.path);
      }
    };
    visit(await this.tree());
    if (found.length > 100) throw new Error('一次最多编译 100 个源文件。');
    return Promise.all(found.map(f => this.resolve(f)));
  }
}
