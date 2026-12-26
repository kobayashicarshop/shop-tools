import { putPhotoFiles, readPhotoFiles, removeUnusedPhotoFiles, sweepPhotoFiles } from './photos.js';

export const CHECKLIST_KEY = 'worktools_checklists_v1';
const MAX_ENTRIES = 2000;
const PHOTO_ID = /^[A-Za-z0-9_-]{1,128}$/;

function validPhotoIds(ids) {
  return Array.isArray(ids) && ids.every(id => typeof id === 'string' && PHOTO_ID.test(id)) &&
    new Set(ids).size === ids.length;
}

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
    const { remarks } = list;
    if (remarks !== undefined && (!remarks || typeof remarks.id !== 'string' || !remarks.id ||
        typeof remarks.text !== 'string' || (remarks.photos !== undefined && !validPhotoIds(remarks.photos)))) {
      throw new Error('報告書の備考欄の形式が不正です。');
    }
    const itemIds = new Set(remarks ? [remarks.id] : []);
    for (const item of list.items) {
      if (!item || typeof item.id !== 'string' || !item.id || itemIds.has(item.id) ||
          typeof item.text !== 'string' || typeof item.note !== 'string' ||
          typeof item.done !== 'boolean' || typeof item.section !== 'boolean' ||
          (item.photos !== undefined && !validPhotoIds(item.photos))) {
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

export function photoIdsForList({ items, remarks }) {
  return items.flatMap(item => item.photos ?? []).concat(remarks?.photos ?? []);
}

function referencedPhotos(lists) {
  const refs = new Set();
  for (const list of lists) {
    for (const id of photoIdsForList(list)) refs.add(id);
  }
  return refs;
}

const currentRefs = () => referencedPhotos(readLists());

export function releasePhotos(ids = []) {
  // Photo IDs are immutable and may be held by a duplicated record.
  void removeUnusedPhotoFiles(ids, currentRefs).catch(() => {});
}

export function tidyPhotos() {
  void sweepPhotoFiles(currentRefs).catch(() => {});
}

function base64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function readAttachedPhotos(entries) {
  const ids = [...new Set(entries.flatMap(entry => entry.photos ?? []))];
  const files = await readPhotoFiles(ids);
  if (files.size !== ids.length) throw new Error('一部の写真を読み込めませんでした。写真の状態を確認してください。');
  return files;
}

export async function exportChecklists(listId) {
  const allLists = readLists();
  const lists = listId === undefined ? allLists : allLists.filter(list => list.id === listId);
  if (listId !== undefined && !lists.length) throw new Error('書き出すチェックリストが見つかりません。');
  const ids = [...referencedPhotos(lists)];
  if (!ids.length) return { version: 1, lists };
  const blobs = await readPhotoFiles(ids);
  const photos = [];
  for (const id of ids) {
    const blob = blobs.get(id);
    if (!blob) throw new Error('保存された写真の一部を読み込めません。');
    photos.push({ id, jpeg: await base64(blob) });
  }
  return { version: 2, lists, photos };
}

function photoFromBackup(jpeg) {
  if (typeof jpeg !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(jpeg) || jpeg.length % 4 !== 0) {
    throw new Error('写真のバックアップ形式が不正です。');
  }
  const raw = atob(jpeg);
  if (!raw.startsWith('\xff\xd8\xff') || !raw.endsWith('\xff\xd9')) {
    throw new Error('写真のバックアップ形式が不正です。');
  }
  const bytes = Uint8Array.from(raw, ch => ch.charCodeAt(0));
  return new Blob([bytes], { type: 'image/jpeg' });
}

export function validateChecklistBackup(backup) {
  if (backup?.version !== 1 && backup?.version !== 2) {
    throw new Error('対応するチェックリストのバックアップ形式ではありません。');
  }
  const lists = validateLists(backup.lists);
  const remaining = referencedPhotos(lists);
  const photos = new Map();
  if (backup.version === 2) {
    if (!Array.isArray(backup.photos)) throw new Error('写真のバックアップ形式が不正です。');
    for (const photo of backup.photos) {
      if (!photo || !remaining.delete(photo.id)) throw new Error('写真の対応が不正です。');
      photos.set(photo.id, photoFromBackup(photo.jpeg));
    }
  }
  if (remaining.size) throw new Error('バックアップに必要な写真が入っていません。');
  return { lists, photos };
}

// Save new files under fresh IDs before changing the visible records. Old files
// stay available until every part of a combined restore has succeeded.
export async function replaceChecklists({ lists, photos }) {
  const ids = await putPhotoFiles([...photos.values()]);
  const mapping = new Map([...photos.keys()].map((id, index) => [id, ids[index]]));
  const remap = entry => entry.photos ? { ...entry, photos: entry.photos.map(id => mapping.get(id)) } : entry;
  const restored = lists.map(list => {
    const copy = { ...list, items: list.items.map(remap) };
    if (list.remarks) copy.remarks = remap(list.remarks);
    return copy;
  });
  let previous;
  let written;
  let detached = [];
  try {
    written = JSON.stringify(validateLists(restored));
    previous = localStorage.getItem(CHECKLIST_KEY);
    try { detached = [...referencedPhotos(validateLists(JSON.parse(previous ?? '[]')))]; } catch { /* damaged data can be replaced */ }
    localStorage.setItem(CHECKLIST_KEY, written);
  } catch (error) {
    releasePhotos(ids);
    throw error;
  }
  return {
    lists: restored,
    complete() {
      releasePhotos(detached);
    },
    rollback() {
      if (localStorage.getItem(CHECKLIST_KEY) !== written) return false;
      if (previous === null) localStorage.removeItem(CHECKLIST_KEY);
      else localStorage.setItem(CHECKLIST_KEY, previous);
      releasePhotos(ids);
      return true;
    }
  };
}
