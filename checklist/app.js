import {
  CHECKLIST_KEY, exportChecklists, readAttachedPhotos, readLists, releasePhotos, replaceChecklists,
  tidyPhotos, validateChecklistBackup, writeLists
} from './store.js?v=13';
import { createPdf } from './pdf.js?v=13';
import { encodePhoto, putPhotoFiles, readPhotoFiles } from './photos.js';

const $ = id => document.getElementById(id);
const app = $('app');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const pending = new Map();
const undoActions = [];
const photoUrls = new Map();
let printUrls = new Map();
let preparedPrint = false;
let photoWrite;
let lists = [];
let tab = 'record';
let query = '';
let view = 'list';
let refreshList;
let busy = false;
let loadFailed = false;
let toastTimer;
let saveTimer;

const newId = () => globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2);
function today() {
  const date = new Date();
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-');
}

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function container(tag, className, ...children) {
  const element = node(tag, undefined, className);
  element.append(...children);
  return element;
}

function button(text, action, className) {
  const element = node('button', text, className);
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
}

function input(value, type = 'text', placeholder = '') {
  const element = node('input');
  element.type = type;
  element.value = value;
  element.placeholder = placeholder;
  return element;
}

function area(value, rows, placeholder = '') {
  const element = node('textarea');
  element.value = value;
  element.rows = rows;
  element.placeholder = placeholder;
  return element;
}

function field(label, control) {
  return container('label', 'field', node('span', label), control);
}

function checkbox(checked, text, className = '') {
  const control = input('', 'checkbox');
  control.checked = checked;
  const mark = node('span', undefined, 'mark');
  mark.setAttribute('aria-hidden', 'true');
  const caption = node('span', text, 'check-caption');
  const label = container('label', 'check ' + className, control, mark, caption);
  return { control, label };
}

function heading(text) {
  const element = node('h2', text);
  element.tabIndex = -1;
  return element;
}

function notify(message, tone = 'success') {
  clearTimeout(saveTimer);
  clearTimeout(toastTimer);
  $('toast').hidden = false;
  $('toast').dataset.tone = tone;
  $('toast').textContent = message;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3200);
}

function saveNotice() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => notify('自動保存しました'), 650);
}

function showError(message, retry = false) {
  clearTimeout(saveTimer);
  $('error-message').textContent = message;
  $('retry').hidden = !retry;
  $('error').hidden = false;
  notify(message, 'error');
}

function displayUndo() {
  const action = undoActions.at(-1);
  $('undo').hidden = !action;
  if (action) $('undo-message').textContent = action.message;
}

function expireUndo(action) {
  const index = undoActions.indexOf(action);
  if (index < 0) return;
  undoActions.splice(index, 1);
  action.expire?.();
  displayUndo();
}

function offerUndo(message, restore, expire) {
  const action = { message, restore, expire, expiresAt: Date.now() + 10000 };
  undoActions.push(action);
  displayUndo();
  setTimeout(() => expireUndo(action), 10000);
}

$('undo-button').onclick = () => {
  const action = undoActions.at(-1);
  if (action && Date.now() >= action.expiresAt) { expireUndo(action); return; }
  if (!action || !action.restore()) return;
  undoActions.pop();
  displayUndo();
  notify('元に戻しました');
};

function loadLists() {
  try {
    lists = readLists();
    loadFailed = false;
    return true;
  } catch {
    loadFailed = true;
    showError('保存データを読み込めません。バックアップから復元してください。');
    return false;
  }
}

function getById(entries, id) {
  const entry = entries.find(candidate => candidate.id === id);
  if (!entry) throw new Error('対象が見つかりません。一覧を開き直してください。');
  return entry;
}

function commit(update) {
  try {
    const current = readLists();
    for (const apply of pending.values()) apply(current);
    const result = update?.(current);
    writeLists(current);
    lists = current;
    pending.clear();
    $('error').hidden = true;
    return { ok: true, result };
  } catch (error) {
    const message = error.name === 'QuotaExceededError' || error.name === 'SecurityError'
      ? '保存できませんでした。端末の空き容量やブラウザーの設定をご確認ください。'
      : '保存できませんでした。' + error.message;
    showError(message, pending.size > 0);
    return { ok: false };
  }
}

function updateList(id, update) {
  return commit(current => {
    const list = getById(current, id);
    const result = update(list);
    list.updated = new Date().toISOString();
    return result;
  });
}

function bindField(control, listId, key, itemId) {
  control.addEventListener('input', () => {
    const value = control.value;
    pending.set(JSON.stringify([listId, itemId, key]), current => {
      const list = getById(current, listId);
      const entry = itemId ? getById(list.items, itemId) : list;
      entry[key] = value;
      list.updated = new Date().toISOString();
    });
    if (commit().ok) saveNotice();
  });
}

function flushFields() {
  if (!pending.size) return true;
  if (!commit().ok) return false;
  notify('保存しました');
  return true;
}

$('retry').onclick = flushFields;
window.__toolBeforeLeave = async () => {
  if (photoWrite) await photoWrite;
  if (pending.size && !flushFields()) throw new Error('チェックリストの保存に失敗しました');
};
window.addEventListener('beforeunload', event => {
  if (pending.size || photoWrite) {
    event.preventDefault();
    event.returnValue = '';
  }
});

function selectedList() {
  try {
    const [, hash] = location.hash.match(/^#(?:edit|record)\/(.+)$/) ?? [];
    return lists.find(list => list.id === decodeURIComponent(hash ?? ''));
  } catch {
    return undefined;
  }
}

function animateContent(element) {
  if (reduceMotion.matches || typeof element.animate !== 'function') return;
  element.getAnimations?.().forEach(animation => animation.cancel());
  element.animate([
    { opacity: .76, transform: 'translateY(4px)' },
    { opacity: 1, transform: 'translateY(0)' }
  ], { duration: 160, easing: 'ease-out' });
}

function open(screen = 'list', id, replace = false) {
  if (!flushFields()) return;
  const url = new URL(location.href);
  url.hash = id ? screen + '/' + encodeURIComponent(id) : '';
  const changed = url.href !== location.href;
  if (changed) {
    if (replace) history.replaceState(null, '', url);
    else history.pushState(null, '', url);
  }
  render();
  window.scrollTo(0, 0);
  app.querySelector('h2')?.focus({ preventScroll: true });
  if (changed) animateContent(app);
}

function render() {
  const selected = selectedList();
  view = selected && !loadFailed ? (location.hash.startsWith('#edit/') || selected.template ? 'edit' : 'record') : 'list';
  $('screen').dataset.view = view;
  if (view !== 'list') tab = selected.template ? 'template' : 'record';
  refreshList = undefined;
  if ($('photo-dialog').open) $('photo-dialog').close();
  clearPhotoUrls(photoUrls);
  app.replaceChildren();
  $('backup').hidden = view !== 'list';
  if (view === 'edit') renderEditor(selected);
  else if (view === 'record') renderRecord(selected);
  else renderList();
  syncBusy();
}

window.addEventListener('popstate', () => {
  if (!flushFields()) return;
  render();
  animateContent(app);
});
window.addEventListener('storage', event => {
  if (event.key !== CHECKLIST_KEY && event.key !== null) return;
  const wasBlocked = loadFailed;
  if (loadLists() && wasBlocked) {
    $('error').hidden = true;
    render();
  } else if (view === 'list') refreshList?.();
});

function newItem(text = '', section = false) {
  return { id: newId(), text, note: '', done: false, section };
}

function titleOf(list) {
  return list.title.trim() || (list.template ? '無題のテンプレート' : '無題のチェックリスト');
}

function itemsOf(list) {
  return list.items.filter(item => item.text.trim() || (!item.section && (item.note.trim() || item.photos?.length)));
}

function itemText(item) {
  return item.text.trim() || '項目名未入力';
}

function measure(list) {
  const items = itemsOf(list).filter(item => !item.section);
  const total = items.length;
  const done = items.filter(item => item.done).length;
  const rounded = total ? Math.round(done / total * 100) : 0;
  const percent = done < total ? Math.min(99, rounded) : rounded;
  const count = done + ' / ' + total + ' 項目完了';
  return { total, done, percent, count, text: count + '（' + percent + '%）' };
}

function progress() {
  const caption = node('p', undefined, 'progress-text');
  const rate = node('span', undefined, 'progress-rate');
  const summary = container('div', 'progress-heading', caption, rate);
  const bar = node('div', undefined, 'progress-bar');
  const track = container('div', 'progress', bar);
  const element = container('div', 'progress-group', summary, track);
  track.setAttribute('role', 'progressbar');
  track.setAttribute('aria-label', 'チェックリストの進捗');
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');
  return {
    element,
    update(list) {
      const status = measure(list);
      if (status.percent === 100) element.dataset.stage = 'complete';
      else if (status.done > 0) element.dataset.stage = 'started';
      else element.dataset.stage = 'not-started';
      caption.textContent = status.count;
      rate.textContent = status.percent + '%';
      track.setAttribute('aria-valuenow', status.percent);
      track.setAttribute('aria-valuetext', status.text);
      bar.style.transform = 'scaleX(' + (status.total ? status.done / status.total : 0) + ')';
      return status;
    }
  };
}

function makeList() {
  const template = tab === 'template';
  const list = {
    id: newId(), title: '', description: '', target: '', date: template ? '' : today(),
    updated: new Date().toISOString(), template, items: []
  };
  if (commit(current => current.push(list)).ok) {
    query = '';
    open('edit', list.id);
  }
}

function copyList(id, kind) {
  const { ok, result: list } = commit(current => {
    const source = getById(current, id);
    const copy = {
      ...source,
      id: newId(),
      updated: new Date().toISOString(),
      items: source.items.map(item => ({ ...item, id: newId() }))
    };
    if (kind === 'duplicate') {
      copy.title = titleOf(source) + '（コピー）';
    } else {
      copy.template = kind === 'template';
      copy.target = '';
      copy.date = copy.template ? '' : today();
      copy.items.forEach(item => {
        item.done = false;
        delete item.photos;
        if (copy.template) item.note = '';
      });
    }
    current.push(copy);
    return copy;
  });
  if (!ok) return;
  query = '';
  open(list.template || kind === 'duplicate' ? 'edit' : 'record', list.id);
  notify(kind === 'template' ? 'テンプレートを保存しました' : '作成しました');
}

function deleteList(id) {
  const { ok, result: removed } = commit(current => {
    const list = getById(current, id);
    current.splice(current.indexOf(list), 1);
    return list;
  });
  if (!ok) return;
  refreshList();
  offerUndo('「' + titleOf(removed) + '」を削除しました', () => {
    const restored = commit(current => {
      if (!current.some(list => list.id === id)) current.push(removed);
    }).ok;
    if (restored) refreshList?.();
    return restored;
  }, () => releasePhotos(removed.items.flatMap(item => item.photos ?? [])));
}

function searchValue(text) {
  return text.normalize('NFKC').toLocaleLowerCase('ja');
}

function renderList() {
  const search = input(query, 'search', 'タイトル・対象名・項目など');
  const create = button('＋ 新規作成', makeList, 'primary');
  const recordTab = button('実施記録', () => switchTab('record'));
  const templateTab = button('テンプレート', () => switchTab('template'));
  const switcher = container('div', 'switcher', recordTab, templateTab);
  switcher.setAttribute('role', 'group');
  switcher.setAttribute('aria-label', 'チェックリストの種類');
  const resultCount = node('p', undefined, 'search-count hint');
  resultCount.setAttribute('aria-live', 'polite');
  const cards = node('div', undefined, 'list-cards');
  search.addEventListener('input', () => { query = search.value; draw(); });

  function switchTab(value) {
    if (tab === value) return;
    tab = value;
    draw();
    animateContent(cards);
  }
  function draw() {
    const template = tab === 'template';
    recordTab.setAttribute('aria-pressed', !template);
    templateTab.setAttribute('aria-pressed', template);
    create.textContent = template ? '＋ テンプレートを作成' : '＋ 新規作成';
    create.disabled = loadFailed;
    cards.replaceChildren();
    resultCount.textContent = '';
    if (loadFailed) return;
    const term = searchValue(query.trim());
    const matches = lists.filter(list => list.template === template && (!term || [
      titleOf(list), list.target, list.description, list.date, ...list.items.flatMap(item => [item.text, item.note])
    ].some(text => searchValue(text).includes(term)))).sort((a, b) => b.updated.localeCompare(a.updated));
    if (term && matches.length) resultCount.textContent = matches.length + ' 件見つかりました';

    for (const list of matches) {
      const card = container('article', 'card list-card', node('h3', titleOf(list)));
      const metadata = list.template ? measure(list).total + ' 項目' : [list.target, list.date].filter(Boolean).join(' ・ ');
      if (metadata) card.append(node('p', metadata, 'hint'));
      if (!list.template) {
        const meter = progress();
        meter.update(list);
        card.dataset.stage = meter.element.dataset.stage;
        card.append(meter.element);
      } else {
        card.classList.add('template-card');
      }
      const primary = list.template
        ? button('このテンプレートを使う', () => copyList(list.id, 'record'), 'primary')
        : button('開く', () => open('record', list.id), 'primary');
      card.append(container('div', 'row list-actions', primary,
        button('編集', () => open('edit', list.id)),
        button('複製', () => copyList(list.id, 'duplicate')),
        button('削除', () => deleteList(list.id), 'danger')));
      cards.append(card);
    }
    if (!matches.length) {
      const message = term ? '検索に一致する結果がありません。'
        : template ? 'テンプレートはまだありません。' : '実施記録はまだありません。';
      cards.append(container('div', 'card empty-card', node('p', message, 'hint')));
    }
  }

  app.append(container('div', 'list-toolbar', switcher, create),
    field('チェックリストを検索', search), resultCount, cards);
  refreshList = draw;
  draw();
}

function recordFields(list) {
  const target = input(list.target, 'text', '車両名・案件名など');
  const date = input(list.date, 'date');
  bindField(target, list.id, 'target');
  bindField(date, list.id, 'date');
  return container('div', 'metadata', field('対象名', target), field('実施日', date));
}

function renderEditor(initial) {
  const id = initial.id;
  const title = input(initial.title, 'text', '例：ドライブレコーダー取付後の確認');
  const description = area(initial.description, 2);
  bindField(title, id, 'title');
  bindField(description, id, 'description');

  const entries = node('div', undefined, 'editor-entries');
  const bulk = area('', 4, '1行に1項目');
  const listButton = button('‹ 一覧へ', () => open());
  const actions = container('div', 'row top-actions', listButton);
  if (!initial.template) actions.append(button('実施記録を開く', () => open('record', id), 'primary'));
  const top = container('section', 'card record-header',
    heading(initial.template ? 'テンプレートの編集' : 'チェックリストの編集'),
    node('p', '変更は自動保存されます。', 'hint'),
    field('タイトル', title), field('説明', description));
  if (!initial.template) top.append(recordFields(initial));

  function drawItems(focusId) {
    const list = lists.find(list => list.id === id);
    if (!list) { open(); return; }
    entries.replaceChildren();
    if (!list.items.length) entries.append(node('p', '項目または見出しを追加してください。', 'hint'));
    list.items.forEach((item, index) => {
      const name = input(item.text);
      bindField(name, id, 'text', item.id);
      const up = button('↑', () => moveItem(item.id, -1));
      up.setAttribute('aria-label', '上へ移動');
      up.disabled = index === 0;
      const down = button('↓', () => moveItem(item.id, 1));
      down.setAttribute('aria-label', '下へ移動');
      down.disabled = index === list.items.length - 1;
      const content = container('div', 'editor-entry', field(item.section ? 'セクション見出し' : '項目名', name));
      if (item.section) content.classList.add('editor-section');
      if (!item.section) {
        const note = area(item.note, 1);
        bindField(note, id, 'note', item.id);
        content.append(field('備考', note));
      }
      content.append(container('div', 'row item-actions', up, down,
        button('削除', () => deleteItem(item.id), 'danger')));
      entries.append(content);
      if (item.id === focusId) name.focus();
    });
  }

  function addItems(items, focusId) {
    if (!updateList(id, list => list.items.push(...items)).ok) return false;
    drawItems(focusId);
    saveNotice();
    return true;
  }
  function addOne(section) {
    const item = newItem('', section);
    addItems([item], item.id);
  }
  function addBulk() {
    const lines = bulk.value.split(/\r\n|\r|\n/).map(line => line.trim()).filter(Boolean);
    if (lines.length && addItems(lines.map(line => newItem(line)))) bulk.value = '';
  }
  function moveItem(itemId, direction) {
    if (updateList(id, list => {
      const item = getById(list.items, itemId);
      const index = list.items.indexOf(item);
      const next = index + direction;
      if (next < 0 || next >= list.items.length) return;
      [list.items[index], list.items[next]] = [list.items[next], list.items[index]];
    }).ok) {
      drawItems(itemId);
      saveNotice();
    }
  }
  function deleteItem(itemId) {
    const { ok, result } = updateList(id, list => {
      const item = getById(list.items, itemId);
      const index = list.items.indexOf(item);
      const nextId = list.items[index + 1]?.id;
      list.items.splice(index, 1);
      return { item, index, nextId };
    });
    if (!ok) return;
    drawItems();
    offerUndo(result.item.section ? '見出しを削除しました' : '項目を削除しました', () => {
      const restored = updateList(id, list => {
        if (list.items.some(item => item.id === itemId)) return;
        const nextIndex = list.items.findIndex(item => item.id === result.nextId);
        list.items.splice(nextIndex < 0 ? result.index : nextIndex, 0, result.item);
      }).ok;
      if (restored) {
        if (view === 'edit' && selectedList()?.id === id) drawItems(itemId);
        else render();
      }
      return restored;
    }, () => releasePhotos(result.item.photos));
  }

  const add = container('div', 'row', button('＋ 項目', () => addOne(false), 'accent'), button('＋ 見出し', () => addOne(true)));
  const bulkPanel = container('details', 'bulk',
    node('summary', '複数行から一括追加'), field('追加する項目', bulk), button('入力した行を追加', addBulk));
  app.append(actions, top, container('section', 'card', node('h2', '項目'), entries, add, bulkPanel));
  drawItems();
}

function clearPhotoUrls(urls) {
  for (const url of urls.values()) URL.revokeObjectURL(url);
  urls.clear();
}

function photoPanel(listId, initial) {
  const itemId = initial.id;
  const title = itemText(initial);
  const gallery = node('div', undefined, 'photo-grid');
  const status = node('span', undefined, 'photo-status hint');
  status.setAttribute('role', 'status');
  const upload = input('', 'file');
  upload.accept = 'image/*';
  upload.multiple = true;
  upload.dataset.task = '';
  upload.setAttribute('aria-label', title + ' の写真を追加');
  upload.addEventListener('change', async () => {
    const files = [...upload.files];
    upload.value = '';
    if (!files.length || busy) return;
    const task = runTask(() => attach(files));
    photoWrite = task;
    try { await task; } finally { if (photoWrite === task) photoWrite = undefined; }
  });
  const picker = container('label', 'file', node('span', '写真を追加'), upload);
  const controls = container('div', 'row photo-actions', picker, status);
  const panel = container('div', 'photo-panel', controls, gallery);
  let renderVersion = 0;

  function latestIds() {
    return lists.find(list => list.id === listId)?.items.find(item => item.id === itemId)?.photos ?? [];
  }

  function showPhotoCount(count) {
    status.textContent = count ? '写真 ' + count + '枚' : '';
  }

  async function attach(files) {
    const photos = [];
    let skipped = 0;
    status.dataset.phase = 'reading';
    status.style.setProperty('--photo-progress', '0%');
    try {
      for (const [index, file] of files.entries()) {
        status.textContent = '写真を読み込み中 ' + (index + 1) + ' / ' + files.length;
        try { photos.push(await encodePhoto(file)); } catch { skipped++; }
        status.style.setProperty('--photo-progress', 100 * (index + 1) / files.length + '%');
      }
      if (!photos.length) throw new Error('写真を読み込めません。JPEGやPNGに変換してお試しください。');
      status.dataset.phase = 'saving';
      status.textContent = '写真を保存中…';
      const ids = await putPhotoFiles(photos);
      const saved = updateList(listId, list => {
        const item = getById(list.items, itemId);
        item.photos = [...(item.photos ?? []), ...ids];
      }).ok;
      if (!saved) { releasePhotos(ids); return; }
      void draw(latestIds());
      const message = '写真を' + ids.length + '枚保存しました';
      notify(skipped ? message + '。' + skipped + '枚を読み込めませんでした。' : message, skipped ? 'attention' : 'success');
    } finally {
      delete status.dataset.phase;
      status.style.removeProperty('--photo-progress');
      showPhotoCount(latestIds().length);
    }
  }

  function openPhoto(id, url, index) {
    const dialog = $('photo-dialog');
    const picture = $('photo-full');
    $('photo-title').textContent = title + 'の写真 ' + (index + 1);
    picture.hidden = !url;
    $('photo-missing').hidden = Boolean(url);
    if (url) {
      picture.src = url;
      picture.alt = title + 'の添付写真 ' + (index + 1);
    } else {
      picture.removeAttribute('src');
    }
    $('photo-remove').onclick = () => {
      dialog.close();
      const removed = updateList(listId, list => {
        const item = getById(list.items, itemId);
        const ids = item.photos ?? [];
        const position = ids.indexOf(id);
        if (position < 0) throw new Error('写真が見つかりません。');
        item.photos = ids.filter(photoId => photoId !== id);
        return position;
      });
      if (!removed.ok) return;
      void draw(latestIds());
      offerUndo('写真を削除しました', () => {
        const restored = updateList(listId, list => {
          const item = getById(list.items, itemId);
          const ids = item.photos ?? [];
          if (!ids.includes(id)) ids.splice(removed.result, 0, id);
          item.photos = ids;
        }).ok;
        if (restored && panel.isConnected) void draw(latestIds());
        return restored;
      }, () => {
        if (!selectedList()?.items.some(item => item.photos?.includes(id))) {
          const objectUrl = photoUrls.get(id);
          if (objectUrl) URL.revokeObjectURL(objectUrl);
          photoUrls.delete(id);
        }
        releasePhotos([id]);
      });
    };
    dialog.showModal();
  }

  async function draw(ids) {
    const version = ++renderVersion;
    showPhotoCount(ids.length);
    if (!ids.length) { gallery.replaceChildren(); return; }
    let files;
    try {
      files = await readPhotoFiles(ids.filter(id => !photoUrls.has(id)));
    } catch {
      files = new Map();
    }
    if (version !== renderVersion || !panel.isConnected) return;
    gallery.replaceChildren();
    ids.forEach((id, index) => {
      if (!photoUrls.has(id) && files.has(id)) photoUrls.set(id, URL.createObjectURL(files.get(id)));
      const url = photoUrls.get(id);
      const thumb = button(url ? '' : '読み込み不可', () => openPhoto(id, url, index), 'photo-thumb');
      thumb.setAttribute('aria-label', '写真' + (index + 1) + 'を拡大');
      if (url) {
        const image = node('img');
        image.alt = '';
        image.loading = 'lazy';
        image.decoding = 'async';
        image.src = url;
        thumb.append(image);
      }
      gallery.append(thumb);
    });
  }

  void draw(initial.photos ?? []);
  return panel;
}

$('photo-dialog').addEventListener('close', () => {
  if (!$('photo-dialog').open) $('photo-full').removeAttribute('src');
});
$('photo-dialog').addEventListener('click', event => {
  const dialog = event.currentTarget;
  if (event.target !== dialog) return;
  const { top, right, bottom, left } = dialog.getBoundingClientRect();
  if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dialog.close();
});

function renderRecord(initial) {
  const id = initial.id;
  const meter = progress();
  const sections = node('div', undefined, 'record-items');
  const { control: only, label: filter } = checkbox(false, '未完了のみ表示', 'filter');
  const reset = button('全チェック解除', () => {
    if (!confirm('すべてのチェックを解除しますか？')) return;
    if (updateList(id, list => list.items.forEach(item => { item.done = false; })).ok) {
      updateChecks();
      notify('すべてのチェックを解除しました');
    }
  }, 'danger');
  const empty = container('div', 'card empty-card', node('p', undefined, 'hint'));
  const groups = [];
  let group = addGroup();
  const entries = new Map();
  for (const item of itemsOf(initial)) {
    if (item.section) {
      group = addGroup(item.text);
      continue;
    }
    const text = itemText(item);
    const { control, label } = checkbox(item.done, text);
    const complete = node('span', '完了', 'item-state');
    complete.setAttribute('aria-hidden', 'true');
    complete.hidden = !item.done;
    label.append(complete);
    const note = area(item.note, 1, '補足があれば入力');
    note.setAttribute('aria-label', text + ' の備考');
    bindField(note, id, 'note', item.id);
    const noteField = field('備考', note);
    noteField.classList.add('record-note');
    const entry = container('div', 'record-item', label, noteField, photoPanel(id, item));
    entries.set(item.id, { entry, control, complete });
    group.ids.push(item.id);
    group.element.append(entry);
    control.addEventListener('change', () => {
      const before = initialItemState(item.id);
      const checked = control.checked;
      const hadFocus = document.activeElement === control;
      if (updateList(id, list => { getById(list.items, item.id).done = checked; }).ok) {
        updateChecks();
        if (entry.hidden && hadFocus) focusNextItem(item.id);
        saveNotice();
      } else control.checked = before;
    });
  }

  function addGroup(text) {
    const element = node('div', undefined, 'record-group');
    if (text) element.append(node('h3', text));
    sections.append(element);
    const group = { element, ids: [] };
    groups.push(group);
    return group;
  }
  function initialItemState(itemId) {
    return selectedList()?.items.find(item => item.id === itemId)?.done ?? false;
  }
  function focusNextItem(itemId) {
    const ordered = [...entries.keys()];
    const index = ordered.indexOf(itemId);
    const nearest = [...ordered.slice(index + 1), ...ordered.slice(0, index).reverse()]
      .map(id => entries.get(id)).find(item => !item.entry.hidden);
    (nearest?.control ?? only).focus({ preventScroll: true });
  }
  function updateChecks() {
    const list = selectedList();
    if (!list) { open(); return; }
    const { total, done } = meter.update(list);
    const states = new Map(list.items.map(item => [item.id, item.done]));
    reset.disabled = !done;
    only.disabled = !total;
    let visible = 0;
    for (const group of groups) {
      let groupVisible = 0;
      for (const itemId of group.ids) {
        const item = entries.get(itemId);
        const checked = states.get(itemId);
        item.control.checked = !!checked;
        item.complete.hidden = !checked;
        item.entry.classList.toggle('is-done', !!checked);
        item.entry.hidden = checked === undefined || (only.checked && checked);
        if (!item.entry.hidden) groupVisible++;
      }
      group.element.hidden = only.checked && groupVisible === 0;
      visible += groupVisible;
    }
    empty.hidden = visible > 0;
    empty.firstElementChild.textContent = total ? '未完了の項目はありません。' : '編集画面から項目を追加できます。';
  }

  only.addEventListener('change', updateChecks);
  const reportTitle = heading('作業報告書');
  const report = container('section', 'card report-actions', reportTitle,
    container('div', 'row output-actions',
      taskButton('報告書PDFを作成', exportPdf, {
        workingLabel: 'PDFを作成中…', className: 'primary', completeLabel: 'PDFを作成しました'
      }),
      taskButton('印刷', printReport, { workingLabel: '印刷' }),
      taskButton('テキストをコピー', copyText, { workingLabel: 'コピー中…' }),
      button('テンプレートに保存', () => copyList(id, 'template'))));
  const jumpToReport = button('報告書へ', () => {
    const behavior = reduceMotion.matches ? 'auto' : 'smooth';
    report.scrollIntoView({ behavior, block: 'start' });
    reportTitle.focus({ preventScroll: true });
  }, 'report-link');
  app.append(
    container('div', 'row top-actions', button('‹ 一覧へ', () => open()),
      container('div', 'row', button('編集', () => open('edit', id)), jumpToReport)),
    container('section', 'card record-header', heading(titleOf(initial)),
      ...(initial.description ? [node('p', initial.description, 'description')] : []), recordFields(initial)),
    container('div', 'card record-progress', meter.element),
    container('section', 'record-content', container('div', 'card row checklist-controls', filter, reset), sections, empty),
    report);
  updateChecks();
}

function documentData() {
  lists = readLists();
  const list = selectedList();
  if (!list) throw new Error('対象の実施記録が見つかりません。');
  return {
    title: titleOf(list),
    description: list.description,
    metadata: [
      list.target.trim() && '対象名：' + list.target,
      list.date && '実施日：' + list.date
    ].filter(Boolean),
    summary: measure(list).text,
    items: itemsOf(list).map(item => ({ ...item, text: itemText(item) }))
  };
}

function clearPrint() {
  preparedPrint = false;
  clearPhotoUrls(printUrls);
  $('print').replaceChildren();
  document.body.classList.remove('print-record');
}

function fillPrint({ title, description, metadata, summary, items }, urls) {
  const output = $('print');
  output.replaceChildren();
  output.append(node('p', '作業報告書', 'print-report-label'), node('h1', title));
  metadata.forEach(line => output.append(node('p', line)));
  if (description) output.append(node('p', description));
  output.append(node('p', summary, 'print-summary'));
  for (const item of items) {
    if (item.section) {
      output.append(node('h2', item.text));
      continue;
    }
    const entry = container('div', 'print-item',
      node('p', item.text, 'print-item-text'), node('span', item.done ? '✓' : '', 'print-check'));
    if (item.note) entry.append(node('p', '備考：' + item.note, 'print-note'));
    output.append(entry);
    const photoIds = item.photos ?? [];
    const columns = photoIds.length === 1 ? 1 : 2;
    for (let index = 0; index < photoIds.length; index += columns) {
      const row = node('div', undefined, 'print-photos');
      row.dataset.columns = columns;
      for (const id of photoIds.slice(index, index + columns)) {
        if (urls.has(id)) {
          const image = node('img');
          image.alt = item.text + 'の添付写真';
          image.src = urls.get(id);
          row.append(image);
        } else {
          row.append(node('p', '読み込めなかった写真'));
        }
      }
      output.append(row);
    }
  }
  document.body.classList.add('print-record');
}

async function printReport() {
  clearPrint();
  const data = documentData();
  const files = await readAttachedPhotos(data.items);
  printUrls = new Map([...files].map(([id, blob]) => [id, URL.createObjectURL(blob)]));
  try {
    fillPrint(data, printUrls);
    await Promise.all([...$('print').querySelectorAll('img')].map(image => image.decode()));
    preparedPrint = true;
    window.print();
  } catch (error) {
    clearPrint();
    throw error;
  }
}

window.addEventListener('beforeprint', () => {
  if (preparedPrint) return;
  clearPrint();
  if (view !== 'record' || !flushFields()) return;
  try { fillPrint(documentData(), photoUrls); } catch (error) { showError(error.message); }
});
window.addEventListener('afterprint', clearPrint);

function syncBusy() {
  document.querySelectorAll('[data-task]').forEach(control => {
    control.disabled = busy || control.hasAttribute('data-task-complete');
  });
}

async function runTask(action, control, workingLabel) {
  if (busy || !flushFields()) return false;
  busy = true;
  syncBusy();
  const label = control?.textContent;
  if (control && workingLabel) {
    control.textContent = workingLabel;
    control.setAttribute('aria-busy', 'true');
  }
  try {
    await action();
    return true;
  } catch (error) {
    showError(error.name === 'QuotaExceededError'
      ? '端末の空き容量が足りないため、保存できませんでした。'
      : error.message || '処理を完了できませんでした。');
    return false;
  } finally {
    busy = false;
    syncBusy();
    if (control && workingLabel) {
      control.textContent = label;
      control.removeAttribute('aria-busy');
    }
  }
}

function taskButton(label, action, { workingLabel, className, completeLabel } = {}) {
  const control = button(label, async () => {
    const completed = await runTask(action, control, workingLabel);
    if (!completed || !completeLabel || !control.isConnected) return;
    control.dataset.taskComplete = '';
    control.textContent = completeLabel;
    syncBusy();
    setTimeout(() => {
      delete control.dataset.taskComplete;
      control.textContent = label;
      syncBusy();
    }, 1300);
  }, className);
  control.dataset.task = '';
  return control;
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = node('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function exportPdf() {
  const data = documentData();
  const title = data.title.replace(/[\x00-\x1f\\/:*?"<>|]+/g, '_').slice(0, 80);
  const pdf = await createPdf(data, await readAttachedPhotos(data.items));
  download(pdf, title + '_報告書.pdf');
  notify('報告書PDFを作成しました');
}

async function copyText() {
  const { title, metadata, summary, description, items } = documentData();
  const text = [
    title, ...metadata, description, summary,
    ...items.flatMap(item => item.section ? ['【' + item.text + '】']
      : [(item.done ? '☑ ' : '☐ ') + item.text, item.note && '備考：' + item.note,
        item.photos?.length && '写真：' + item.photos.length + '枚'])
  ].filter(Boolean).join('\n');
  try {
    await navigator.clipboard.writeText(text);
    notify('コピーしました');
  } catch {
    $('copy-text').value = text;
    $('copy-dialog').showModal();
    $('copy-text').focus();
    $('copy-text').select();
  }
}

$('export').onclick = () => runTask(async () => {
  const payload = { type: 'worktools_checklists', ...await exportChecklists() };
  download(new Blob([JSON.stringify(payload)], { type: 'application/json' }), 'checklists_' + today() + '.json');
  notify('バックアップを書き出しました');
});

$('import').onchange = async event => {
  const control = event.currentTarget;
  const file = control.files?.[0];
  if (!file) return;
  try {
    await runTask(async () => {
      const backup = JSON.parse(await file.text());
      if (backup?.type !== 'worktools_checklists') throw new Error('チェックリスト専用のバックアップファイルを選んでください。');
      const restored = validateChecklistBackup(backup);
      if (!confirm('現在の実施記録・テンプレート・添付写真を、バックアップ（' + restored.lists.length + '件）で置き換えますか？')) return;
      const replacement = await replaceChecklists(restored);
      replacement.complete();
      lists = replacement.lists;
      loadFailed = false;
      $('error').hidden = true;
      for (const action of [...undoActions]) expireUndo(action);
      displayUndo();
      open('list', undefined, true);
      notify('復元しました');
    });
  } finally {
    control.value = '';
  }
};

loadLists();
render();
tidyPhotos();
