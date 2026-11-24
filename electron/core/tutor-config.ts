import { safeStorage } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { TutorConfig, TutorConfigUpdate } from '../../shared/types';

interface StoredConfig { endpoint: string; model: string; encryptedKey?: string }
const defaults = { endpoint: 'https://api.openai.com/v1', model: '' };
export const isLoopback = (host: string) => ['localhost', '127.0.0.1', '[::1]'].includes(host);

function validateEndpoint(value: string) {
  let url: URL;
  try { url = new URL(value.trim()); }
  catch { throw new Error('请输入模型服务的 API 基础地址。'); }
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname)))) {
    throw new Error('请使用 HTTPS 地址。本机服务可以使用 HTTP，地址中不能包含凭据或查询参数。');
  }
  if (/\/chat\/completions\/?$/.test(url.pathname)) throw new Error('请输入基础地址，例如 https://服务地址/v1。');
  return url.toString().replace(/\/+$/, '');
}

export class TutorConfigStore {
  private value: StoredConfig = defaults;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly file: string) {}

  async load() {
    try {
      const saved = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (typeof saved.model !== 'string' || saved.model.length > 160) return;
      this.value = {
        endpoint: validateEndpoint(saved.endpoint),
        model: saved.model,
        encryptedKey: typeof saved.encryptedKey === 'string' ? saved.encryptedKey : undefined,
      };
    } catch { /* A missing or unreadable config does not prevent the IDE from opening. */ }
  }

  status(): TutorConfig {
    return { endpoint: this.value.endpoint, model: this.value.model, hasKey: Boolean(this.value.encryptedKey) };
  }

  update(input: TutorConfigUpdate) {
    const operation = this.queue.then(async () => {
      if (!input || typeof input.endpoint !== 'string' || input.endpoint.length > 500 ||
          typeof input.model !== 'string' || input.model.length > 160 || !input.model.trim() ||
          (input.key !== undefined && (typeof input.key !== 'string' || input.key.length > 2000 || /[\r\n\x00]/.test(input.key)))) {
        throw new Error('请检查模型名称、地址和 API Key。');
      }
      const endpoint = validateEndpoint(input.endpoint);
      const model = input.model.trim();
      let encryptedKey = endpoint === this.value.endpoint && !input.clearKey ? this.value.encryptedKey : undefined;
      if (input.key?.trim()) {
        if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows 凭据加密不可用，无法保存 API Key。');
        encryptedKey = safeStorage.encryptString(input.key.trim()).toString('base64');
      }
      const next = { endpoint, model, encryptedKey };
      const temporary = path.join(path.dirname(this.file), 'tutor-config.tmp');
      await fs.writeFile(temporary, JSON.stringify(next, null, 2));
      await fs.rename(temporary, this.file);
      this.value = next;
      return this.status();
    });
    this.queue = operation.catch(() => {});
    return operation;
  }

  connection() {
    const { endpoint, model, encryptedKey } = this.value;
    if (!model) throw new Error('请先在教学 AI 面板配置模型。');
    if (!encryptedKey && !isLoopback(new URL(endpoint).hostname)) throw new Error('请先为远程模型服务填写 API Key。');
    let key = 'local';
    if (encryptedKey) {
      try { key = safeStorage.decryptString(Buffer.from(encryptedKey, 'base64')); }
      catch { throw new Error('无法读取已保存的 API Key，请重新填写。'); }
    }
    return { endpoint, model, key };
  }
}
