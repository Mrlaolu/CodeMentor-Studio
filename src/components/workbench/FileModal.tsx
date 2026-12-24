import ModalDialog from '../ModalDialog';
import type { FileModalState } from './workbenchTypes';

const MODAL_TITLES: Record<FileModalState['type'], string> = {
  new: '新建文件',
  folder: '新建文件夹',
  rename: '重命名',
  'save-as': '另存为工程文件',
  restore: '还原历史版本',
  close: '保存修改？',
};

interface FileModalProps {
  modal: FileModalState;
  error: string;
  onValueChange: (value: string) => void;
  onClose: () => void;
  onSubmitPath: () => void;
  onDiscardTab: (path: string) => void;
  onSaveAndCloseTab: (path: string) => void;
  onConfirmRestore: (content: string) => void;
}

export default function FileModal({
  modal,
  error,
  onValueChange,
  onClose,
  onSubmitPath,
  onDiscardTab,
  onSaveAndCloseTab,
  onConfirmRestore,
}: FileModalProps) {
  return (
    <ModalDialog
      titleId="modal-title"
      title={MODAL_TITLES[modal.type]}
      closeLabel="关闭对话框"
      onClose={onClose}
    >
      {modal.type === 'close' ? (
        <>
          <p>“{modal.path}”包含未保存的修改。</p>
          <div className="modal-actions">
            <button type="button" className="secondary" onClick={onClose}>
              取消
            </button>
            <button type="button" className="secondary danger" onClick={() => onDiscardTab(modal.path)}>
              放弃修改
            </button>
            <button type="button" className="primary" onClick={() => onSaveAndCloseTab(modal.path)}>
              保存并关闭
            </button>
          </div>
        </>
      ) : modal.type === 'restore' ? (
        <>
          <p>将历史内容放回当前编辑器。自动保存开启时会写入磁盘，并保留修改前的历史。</p>
          <div className="modal-actions">
            <button type="button" className="secondary" onClick={onClose}>
              取消
            </button>
            <button type="button" className="primary" onClick={() => onConfirmRestore(modal.content)}>
              确认还原
            </button>
          </div>
        </>
      ) : (
        <form
          onSubmit={event => {
            event.preventDefault();
            onSubmitPath();
          }}
        >
          <label>
            相对于工程根目录的路径
            <input
              autoFocus
              aria-label="文件路径"
              value={modal.value}
              onChange={event => onValueChange(event.target.value)}
              onFocus={event => {
                const text = event.target.value;
                if (modal.type === 'folder') {
                  event.target.select();
                  return;
                }
                const slash = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'));
                const dot = text.lastIndexOf('.');
                const start = slash + 1;
                if (dot > start) event.target.setSelectionRange(start, dot);
                else event.target.setSelectionRange(start, text.length);
              }}
            />
          </label>
          <p className="muted small">父目录需已存在，例如 src/main.cpp。已有文件不会被覆盖。</p>
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
          <div className="modal-actions">
            <button type="button" className="secondary" onClick={onClose}>
              取消
            </button>
            <button className="primary" type="submit">
              确定
            </button>
          </div>
        </form>
      )}
    </ModalDialog>
  );
}
