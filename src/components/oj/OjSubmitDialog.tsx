import type { FormEvent } from 'react';
import type { OjProblem, OjSubmitForm } from '../../../shared/oj';
import ModalDialog from '../ModalDialog';
import { catalogLabel, titleOf } from './ojFormat';

export interface SubmitDialogState extends OjSubmitForm {
  problem: OjProblem;
  source: { path: string; content: string };
}

interface OjSubmitDialogProps {
  dialog: SubmitDialogState;
  account: string | null;
  language: string;
  verification: string;
  sourceChanged: boolean;
  working: boolean;
  onLanguageChange: (value: string) => void;
  onVerificationChange: (value: string) => void;
  onSubmit: (event: FormEvent) => void;
  onClose: () => void;
}

export default function OjSubmitDialog({
  dialog,
  account,
  language,
  verification,
  sourceChanged,
  working,
  onLanguageChange,
  onVerificationChange,
  onSubmit,
  onClose,
}: OjSubmitDialogProps) {
  return (
    <ModalDialog
      titleId="oj-submit-title"
      title="提交到校内 OJ"
      closeLabel="关闭提交对话框"
      className="oj-submit-dialog"
      onClose={onClose}
    >
      <form onSubmit={onSubmit}>
        <strong>
          {titleOf(dialog.problem.ref)}
          {'contestId' in dialog.problem.ref && dialog.problem.problemId !== null && ` · ${catalogLabel(dialog.problem.problemId)}`} ·{' '}
          {dialog.problem.title}
        </strong>
        <p title={dialog.source.path}>
          源文件 <code>{dialog.source.path}</code>
        </p>
        {account && (
          <p>
            提交账号 <code>{account}</code>
          </p>
        )}
        <label>
          提交语言
          <select
            aria-label="OJ 提交语言"
            value={language}
            onChange={event => onLanguageChange(event.target.value)}
            required
          >
            <option value="" disabled>
              选择语言
            </option>
            {dialog.languages.map(item => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        {dialog.challenge && (
          <label>
            验证码
            <img src={dialog.challenge} alt="OJ 验证码" />
            <input
              aria-label="OJ 验证码"
              value={verification}
              onChange={event => onVerificationChange(event.target.value)}
              required
              maxLength={40}
            />
          </label>
        )}
        {sourceChanged && (
          <p className="form-error" role="alert">
            当前文件已切换或修改，请重新打开提交窗口。
          </p>
        )}
        <div className="modal-actions">
          <button className="secondary" type="button" onClick={onClose}>
            取消
          </button>
          <button autoFocus className="primary" type="submit" disabled={!language || sourceChanged || working}>
            确认提交
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
