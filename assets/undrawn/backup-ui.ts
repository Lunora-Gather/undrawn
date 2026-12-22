import { BACKUP_LIMIT, encodeBackup, importProgress, parseBackup } from './backup.ts';
import { hasProgress, type SaveData } from './save.ts';

interface BackupActions {
  getSave(): SaveData;
  getLevelIds(): string[];
  canImport(): boolean;
  confirm(button: HTMLButtonElement, description: string, action: () => void): void;
  apply(data: SaveData): boolean;
}

export function setupBackups(shell: HTMLElement, actions: BackupActions): () => void {
  const output = shell.querySelector<HTMLButtonElement>('#save-export')!;
  const input = shell.querySelector<HTMLButtonElement>('#save-import')!;
  const file = shell.querySelector<HTMLInputElement>('#backup-file')!;
  const message = shell.querySelector<HTMLElement>('#backup-notice')!;
  const controller = new AbortController();
  const { signal } = controller;
  function notify(text: string, failed = false): void {
    message.hidden = !text;
    message.textContent = text;
    message.dataset.state = failed ? 'failed' : 'ok';
  }

  output.addEventListener('click', () => {
    const save = actions.getSave();
    if (!hasProgress(save)) return notify('还没有游戏进度，开始游玩后再来备份。');
    try {
      const blob = new Blob([encodeBackup(save)], { type: 'application/json' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'undrawn-' + new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-') + '.json';
      // WebKit starts the download asynchronously.
      window.setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
      link.click();
      notify('已生成备份，请保留下载的 JSON 文件。');
    } catch {
      notify('无法导出，请检查浏览器的下载权限。', true);
    }
  }, { signal });

  input.addEventListener('click', () => {
    notify('');
    file.value = '';
    file.click();
  }, { signal });
  file.addEventListener('change', async () => {
    const selection = file.files?.[0];
    if (!selection || signal.aborted) return;
    notify('');
    if (selection.size > BACKUP_LIMIT) return notify('文件太大，请选择《未绘》导出的备份。', true);
    input.disabled = true;
    try {
      const backup = parseBackup(await selection.text(), actions.getLevelIds());
      if (signal.aborted || !actions.canImport()) return;
      if (!backup) return notify('备份无效或版本不兼容，当前进度未变。', true);
      const local = actions.getSave();
      const changes = importProgress(local, backup);
      const continuation = !local.started ? '可从备份进度继续。'
        : !local.resume && changes.resume ? '继续时将恢复备份中这关的进度。'
          : '保留当前关卡，同题草稿以本机为准。';
      const description = '旅程通关 ' + local.cleared.length + ' → ' + changes.cleared.length
        + ' 关。合并每日题和练习记录，保留更好的成绩和本机设置。'
        + continuation;
      actions.confirm(input, description, () => {
        if (signal.aborted || !actions.canImport()) return;
        const ok = actions.apply(importProgress(actions.getSave(), backup));
        notify(ok ? '已合并进度，返回主菜单即可继续。' : '浏览器无法写入，当前进度未变。', !ok);
      });
    } catch {
      notify('无法读取文件，请重新选择备份。', true);
    } finally {
      input.disabled = false;
    }
  }, { signal });
  return () => controller.abort();
}
