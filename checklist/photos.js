const DATABASE = 'worktools_checklist_photos_v1';
const FILES = 'photos';
const LONG_EDGE = 1800;
const ORPHAN_GRACE = 24 * 60 * 60 * 1000;
const WRITE_BATCH = 12;
let database;

function openDatabase() {
  if (!database) {
    database = new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(FILES);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); database = undefined; };
        resolve(db);
      };
    }).catch(error => {
      database = undefined;
      throw error;
    });
  }
  return database;
}

async function transaction(mode, operation) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(FILES, mode);
    let result;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error ?? new Error('写真の保存処理が中断されました。'));
    try {
      result = operation(tx.objectStore(FILES));
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

export async function readPhotoFiles(ids) {
  const files = new Map();
  if (!ids.length) return files;
  return transaction('readonly', store => {
    for (const id of ids) {
      const request = store.get(id);
      request.onsuccess = () => {
        const bytes = request.result?.bytes;
        if (bytes instanceof ArrayBuffer) files.set(id, new Blob([bytes], { type: 'image/jpeg' }));
      };
    }
    return files;
  });
}

export async function putPhotoFiles(blobs) {
  if (!blobs.length) return [];
  const ids = blobs.map(() => crypto.randomUUID());
  let saved = 0;
  try {
    while (saved < blobs.length) {
      // Store structured-cloned bytes so WebKit can write file data as well.
      const batch = await Promise.all(blobs.slice(saved, saved + WRITE_BATCH).map(blob => blob.arrayBuffer()));
      await transaction('readwrite', store => {
        batch.forEach((bytes, index) => store.add({ bytes }, ids[saved + index]));
      });
      saved += batch.length;
    }
  } catch (error) {
    if (saved) {
      try {
        await transaction('readwrite', store => {
          for (const id of ids.slice(0, saved)) store.delete(id);
        });
      } catch { /* A later sweep removes unreferenced files. */ }
    }
    throw error;
  }
  return ids;
}

export async function removeUnusedPhotoFiles(ids, readReferences) {
  if (!ids.length) return;
  await transaction('readwrite', store => {
    const keep = readReferences();
    for (const id of ids) {
      if (!keep.has(id)) store.delete(id);
    }
  });
}

// Recover unused files left behind if the browser was closed during staging or undo.
export function sweepPhotoFiles(readReferences) {
  return transaction('readwrite', store => {
    const keep = readReferences();
    const now = Date.now();
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const { bytes, unusedSince } = cursor.value;
      if (keep.has(cursor.key)) {
        if (unusedSince) cursor.update({ bytes });
      } else if (!unusedSince) {
        cursor.update({ bytes, unusedSince: now });
      } else if (now - unusedSince >= ORPHAN_GRACE && !readReferences().has(cursor.key)) {
        cursor.delete();
      }
      cursor.continue();
    };
  });
}

export async function withPhotoImage(blob, use) {
  const url = URL.createObjectURL(blob);
  const image = new Image();
  try {
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('写真を読み込めませんでした。'));
      image.src = url;
    });
    return await use(image);
  } finally {
    URL.revokeObjectURL(url);
    image.removeAttribute('src');
  }
}

export async function encodePhoto(file) {
  if (!file.type.startsWith('image/') && !/\.(?:hei[cf]|jpe?g|png|webp|avif)$/i.test(file.name)) {
    throw new Error('画像ファイルを選んでください。');
  }
  return withPhotoImage(file, async image => {
    const scale = Math.min(1, LONG_EDGE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    try {
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) throw new Error('写真を変換できませんでした。');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      return await new Promise((resolve, reject) => {
        canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('写真を変換できませんでした。')), 'image/jpeg', .9);
      });
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  });
}
