import { LoaderCircle, RefreshCw, Settings2 } from 'lucide-react';
import type { CompilerInfo, CompletionStatus, Settings, ToolInfo } from '../../../shared/types';
import ModalDialog from '../ModalDialog';

const TIMEOUT_OPTIONS = [1000, 5000, 10000, 30000, 60000] as const;
const EDITOR_FONT_SIZES = Array.from({ length: 22 }, (_, index) => index + 11);
const UI_FONT_SIZES = [11, 12, 13, 14, 15, 16, 17, 18] as const;

const COMPLETION_STATE_LABEL: Record<CompletionStatus['state'], string> = {
  ready: '就绪',
  disabled: '已关闭',
  missing: '缺少程序',
  error: '异常',
  starting: '按需启动',
};

interface SettingsModalProps {
  settings: Settings;
  compilers: CompilerInfo | null;
  debuggerInfo: ToolInfo | null;
  compilerChecking: boolean;
  completionInfo: CompletionStatus;
  studyCondition: string;
  onUpdateSettings: (patch: Partial<Settings>) => void;
  onBrowseCompiler: (kind: 'c' | 'cpp') => void;
  onBrowseDebugger: () => void;
  onResetDebugger: () => void;
  onDetectTools: () => void;
  onBrowseClangd: () => void;
  onResetClangd: () => void;
  onClose: () => void;
}

export default function SettingsModal({
  settings,
  compilers,
  debuggerInfo,
  compilerChecking,
  completionInfo,
  studyCondition,
  onUpdateSettings,
  onBrowseCompiler,
  onBrowseDebugger,
  onResetDebugger,
  onDetectTools,
  onBrowseClangd,
  onResetClangd,
  onClose,
}: SettingsModalProps) {
  return (
    <ModalDialog
      titleId="settings-title"
      title={
        <>
          <Settings2 size={19} />
          工作台设置
        </>
      }
      closeLabel="关闭设置"
      className="settings-modal"
      onClose={onClose}
    >
      <div className="settings-section">
        {(['cpp', 'c'] as const).map(kind => (
          <div className="compiler-setting" key={kind}>
            <label>
              {kind === 'cpp' ? 'C++ · g++.exe' : 'C · gcc.exe'}
              <span title={compilers?.[kind]?.version}>{compilers?.[kind]?.path ?? '未检测到编译器'}</span>
            </label>
            <button type="button" className="secondary" onClick={() => onBrowseCompiler(kind)}>
              选择…
            </button>
          </div>
        ))}
        <div className="compiler-setting">
          <label>
            GDB · gdb.exe
            <span title={debuggerInfo?.version}>{debuggerInfo?.path ?? '未检测到 GDB'}</span>
          </label>
          <button type="button" className="secondary" aria-label="选择 GDB" onClick={onBrowseDebugger}>
            选择…
          </button>
          {settings.gdbPath && (
            <button type="button" className="secondary" onClick={onResetDebugger}>
              自动检测
            </button>
          )}
        </div>
        <button type="button" className="text-button" onClick={onDetectTools}>
          {compilerChecking ? <LoaderCircle size={13} className="spin" /> : <RefreshCw size={13} />}
          重新检测
        </button>
      </div>

      <div className="settings-grid">
        <label>
          C 标准
          <select
            value={settings.cStandard ?? 'c11'}
            onChange={event => onUpdateSettings({ cStandard: event.target.value as Settings['cStandard'] })}
          >
            <option value="c11">C11（课程默认）</option>
            <option value="c17">C17</option>
          </select>
        </label>
        <label>
          C++ 标准
          <select
            value={settings.standard}
            onChange={event => onUpdateSettings({ standard: event.target.value as Settings['standard'] })}
          >
            <option value="c++17">C++17</option>
            <option value="c++20">C++20</option>
            <option value="c++23">C++23（需编译器支持）</option>
          </select>
        </label>
        <label>
          样例测试时限
          <select
            value={settings.timeoutMs}
            onChange={event => onUpdateSettings({ timeoutMs: Number(event.target.value) })}
          >
            {TIMEOUT_OPTIONS.map(ms => (
              <option key={ms} value={ms}>
                {ms / 1000} 秒
              </option>
            ))}
          </select>
        </label>
        <label>
          编辑器字号
          <select
            value={settings.fontSize}
            onChange={event => onUpdateSettings({ fontSize: Number(event.target.value) })}
          >
            {EDITOR_FONT_SIZES.map(size => (
              <option key={size}>{size}</option>
            ))}
          </select>
        </label>
      </div>

      <div className="settings-grid display-settings">
        <label className="settings-zoom">
          界面缩放 · {settings.uiZoom}%
          <input
            aria-label="界面缩放"
            type="range"
            min="75"
            max="150"
            step="5"
            value={settings.uiZoom}
            onChange={event => onUpdateSettings({ uiZoom: Number(event.target.value) })}
          />
        </label>
        <label>
          界面主题
          <select
            value={settings.theme}
            onChange={event => onUpdateSettings({ theme: event.target.value as Settings['theme'] })}
          >
            <option value="dark">深色</option>
            <option value="light">浅色</option>
          </select>
        </label>
        <label>
          界面字号
          <select
            aria-label="界面字号"
            value={settings.uiFontSize}
            onChange={event => onUpdateSettings({ uiFontSize: Number(event.target.value) })}
          >
            {UI_FONT_SIZES.map(size => (
              <option key={size}>{size}</option>
            ))}
          </select>
        </label>
      </div>

      <section className="completion-settings">
        <div className="completion-heading">
          <strong>代码补全模块</strong>
          <span className={`plugin-state ${completionInfo.state}`} data-testid="completion-status">
            {COMPLETION_STATE_LABEL[completionInfo.state]}
          </span>
        </div>
        <label className="checkbox-setting">
          <input
            type="checkbox"
            aria-label="启用代码补全"
            checked={settings.completionEnabled}
            onChange={event => onUpdateSettings({ completionEnabled: event.target.checked })}
          />
          <span title="Ctrl+Space">启用 clangd 补全</span>
        </label>
        {(completionInfo.state === 'error' || completionInfo.state === 'missing') && <p>{completionInfo.message}</p>}
        <code title={completionInfo.path}>{completionInfo.path}</code>
        <div className="completion-actions">
          <button type="button" className="secondary" onClick={onBrowseClangd}>
            选择 clangd…
          </button>
          <button type="button" onClick={onResetClangd}>
            使用内置版本
          </button>
        </div>
      </section>

      <section className="learning-settings">
        <div className="completion-heading">
          <strong>教学辅导与课堂同步</strong>
        </div>
        <label className="checkbox-setting">
          <input
            type="checkbox"
            checked={settings.adaptiveTutor !== false}
            onChange={event => onUpdateSettings({ adaptiveTutor: event.target.checked })}
          />
          <span>启用行为辅导</span>
        </label>
        <p className="setting-note">
          画像持续保存在本机，未登录时共用访客空间。开启辅导后会向所选模型发送行为与画像摘要，AI 可在沙盒验证所附的 C 代码。
        </p>
        <label className="checkbox-setting">
          <input
            type="checkbox"
            disabled={Boolean(studyCondition)}
            checked={settings.classroomSync !== false && !studyCondition}
            onChange={event => onUpdateSettings({ classroomSync: event.target.checked })}
          />
          <span>参与课堂行为同步</span>
        </label>
        <p className="setting-note">
          {studyCondition
            ? `本地实验组 ${studyCondition} · 课堂上传已暂停`
            : settings.classroomSync !== false
              ? '登录后按 OJ 账号同步行为统计，含普通工程，不含画像、源码、样例和对话。'
              : '已暂停收集新上传记录及重试。恢复时会继续发送原队列。'}
        </p>
        <label className="checkbox-setting">
          <input
            type="checkbox"
            checked={settings.semanticGuardrail === true}
            onChange={event => onUpdateSettings({ semanticGuardrail: event.target.checked })}
          />
          <span>启用二级语义门控</span>
        </label>
        <p className="setting-note">
          在 L1/L2 通过词法检查后追加轻量语义复核（4 秒超时自动放行），拦截自然语言隐性剧透与实证虚构。
        </p>
      </section>

      <label className="checkbox-setting">
        <input
          type="checkbox"
          aria-label="自动保存"
          checked={settings.autoSave}
          onChange={event => onUpdateSettings({ autoSave: event.target.checked })}
        />
        <span>自动保存</span>
      </label>

      <div className="modal-actions">
        <button type="button" className="primary" onClick={onClose}>
          完成
        </button>
      </div>
    </ModalDialog>
  );
}
