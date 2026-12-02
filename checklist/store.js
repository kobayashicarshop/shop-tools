export const CHECKLIST_KEY = 'worktools_checklists_v1';
const BACKUP_VERSION = 1;
const MAX_ENTRIES = 2000;

export function validateLists(lists) {
  if (!Array.isArray(lists) || lists.length > MAX_ENTRIES) {
    throw new Error('チェックリストの形式または件数が不正です（最大2,000件）。');
  }
  const ids = new Set();
  for (const list of lists) {
    if (!list || typeof list.id !== 'string' || !list.id || ids.has(list.id) ||
        !['title', 'description', 'target', 'date', 'updated'].every(key => typeof list[key] === 'string') ||
        typeof list.template !== 'boolean' || !Array.isArray(list.items) || list.items.length > MAX_ENTRIES) {
      throw new Error('チェックリストの形式または項目数が不正です（1件につき最大2,000項目）。');
    }
    ids.add(list.id);
    const itemIds = new Set();
    for (const item of list.items) {
      if (!item || typeof item.id !== 'string' || !item.id || itemIds.has(item.id) ||
          typeof item.text !== 'string' || typeof item.note !== 'string' ||
          typeof item.done !== 'boolean' || typeof item.section !== 'boolean') {
        throw new Error('チェック項目の形式が不正です。');
      }
      itemIds.add(item.id);
    }
  }
  return lists;
}

export function readLists() {
  return validateLists(JSON.parse(localStorage.getItem(CHECKLIST_KEY) ?? '[]'));
}

export function writeLists(lists) {
  localStorage.setItem(CHECKLIST_KEY, JSON.stringify(validateLists(lists)));
}

export function exportChecklists() {
  return { version: BACKUP_VERSION, lists: readLists() };
}

export function validateChecklistBackup(backup) {
  if (backup?.version !== BACKUP_VERSION) {
    throw new Error('対応するチェックリストのバックアップ形式ではありません。');
  }
  return validateLists(backup.lists);
}
