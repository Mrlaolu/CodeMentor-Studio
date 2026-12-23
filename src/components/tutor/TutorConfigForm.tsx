import { useEffect, useState } from 'react';
import type { DesktopAPI, TutorConfig, TutorProtocol } from '../../../shared/types';

interface TutorConfigFormProps {
  api: DesktopAPI;
  config?: TutorConfig;
  selectedSample?: string;
  error: string;
  onError: (message: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  onSavingChange: (saving: boolean) => void;
  onSaved: (next: TutorConfig) => void;
  onCancel: () => void;
}

export default function TutorConfigForm({
  api,
  config,
  selectedSample,
  error,
  onError,
  onDirtyChange,
  onSavingChange,
  onSaved,
  onCancel,
}: TutorConfigFormProps) {
  const [endpoint, setEndpoint] = useState(config?.endpoint ?? 'https://api.openai.com/v1');
  const [protocol, setProtocol] = useState<TutorProtocol>(config?.protocol ?? 'openai-completions');
  const [model, setModel] = useState(config?.model ?? '');
  const [keyInput, setKeyInput] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [saving, setSaving] = useState(false);

  const isDirty = Boolean(
    config &&
      (endpoint !== config.endpoint ||
        protocol !== config.protocol ||
        model !== config.model ||
        keyInput ||
        clearKey),
  );

  useEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  async function save() {
    setSaving(true);
    onSavingChange(true);
    onError('');
    try {
      const result = await api.tutorConfig({
        endpoint,
        model,
        protocol,
        key: keyInput || undefined,
        clearKey,
      });
      if (!result.ok) {
        onError(result.error);
        return;
      }
      setKeyInput('');
      onSaved(result.value);
    } finally {
      setSaving(false);
      onSavingChange(false);
    }
  }

  return (
    <form
      className="tutor-config"
      onSubmit={event => {
        event.preventDefault();
        void save();
      }}
    >
      {selectedSample && (
        <small role="status">
          {config?.model
            ? '样例草稿已备好。请保存或取消配置修改，返回对话确认发送。'
            : '请先配置模型。保存后可继续编辑样例问题，确认发送前不会提交样例。'}
        </small>
      )}
      <label>
        API 类型
        <select value={protocol} onChange={event => setProtocol(event.target.value as TutorProtocol)}>
          <option value="openai-completions">Chat Completions</option>
          <option value="openai-responses">Responses API</option>
        </select>
      </label>
      <label>
        API 基础地址
        <input
          value={endpoint}
          onChange={event => setEndpoint(event.target.value)}
          maxLength={500}
          title="问题与选中的上下文会发送到此地址。"
          required
        />
      </label>
      <label>
        模型名称
        <input
          value={model}
          onChange={event => setModel(event.target.value)}
          placeholder="服务商提供的模型 ID"
          maxLength={160}
          required
        />
      </label>
      <label>
        API Key
        <input
          autoComplete="off"
          type="password"
          value={keyInput}
          onChange={event => setKeyInput(event.target.value)}
          maxLength={2000}
          placeholder={config?.hasKey && endpoint === config.endpoint ? '留空保留现有密钥' : '本机服务可留空'}
        />
      </label>
      {config?.hasKey && (
        <label className="tutor-check">
          <input type="checkbox" checked={clearKey} onChange={event => setClearKey(event.target.checked)} />
          移除已保存的密钥
        </label>
      )}
      {error && (
        <div className="tutor-error" role="alert">
          {error}
        </div>
      )}
      <div className="tutor-actions">
        <button type="button" disabled={saving} onClick={onCancel}>
          取消
        </button>
        <button type="submit" className="primary" disabled={saving}>
          保存模型配置
        </button>
      </div>
    </form>
  );
}
