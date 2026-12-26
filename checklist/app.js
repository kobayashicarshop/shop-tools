import {
  CHECKLIST_KEY, exportChecklists, photoIdsForList, readAttachedPhotos, readLists, releasePhotos,
  replaceChecklists, tidyPhotos, validateChecklistBackup, writeLists
} from './store.js?v=28';
import { ATTACHMENT_LIMIT, createPdf } from './pdf.js?v=33';
import { encodePhoto, putPhotoFiles, readPhotoFiles } from './photos.js';
import { webLinks } from './links.js?v=29';
import { bindEditorDrag } from './reorder.js?v=37';

const $ = id => document.getElementById(id);
const app = $('app');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const pending = new Map();
const undoActions = [];
const photoUrls = new Map();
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
function today(date = new Date()) {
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

function noteLinks(control) {
  const links = node('ul', undefined, 'note-links');

  function update() {
    const destinations = new Set();
    links.replaceChildren();
    for (const { text, href } of webLinks(control.value)) {
      if (destinations.has(href)) continue;
      destinations.add(href);
      const link = node('a', text);
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      links.append(container('li', undefined, link));
    }
    links.hidden = destinations.size === 0;
  }

  control.addEventListener('input', update);
  update();
  return links;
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

function getEntry(list, id) {
  return list.remarks?.id === id ? list.remarks : getById(list.items, id);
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

function removeItemWithUndo(listId, itemId, { recordOnly = false, onRemove, onRestore }) {
  if (busy) return;
  const { ok, result } = updateList(listId, list => {
    const item = getById(list.items, itemId);
    if (recordOnly && (list.template || item.section)) throw new Error('実施記録を開き直してください。');
    const index = list.items.indexOf(item);
    const previousId = list.items[index - 1]?.id;
    const nextId = list.items[index + 1]?.id;
    list.items.splice(index, 1);
    return { list, item, index, previousId, nextId };
  });
  if (!ok) return;
  const { list, item, index, previousId, nextId } = result;
  onRemove(list, item);
  offerUndo(item.section ? '見出しを削除しました' : '項目を削除しました', () => {
    if (busy) return false;
    const restored = updateList(listId, current => {
      if (recordOnly && current.template) throw new Error('実施記録を開き直してください。');
      if (current.items.some(entry => entry.id === itemId)) return current;
      let position = current.items.findIndex(entry => entry.id === nextId);
      if (position < 0) {
        const previous = current.items.findIndex(entry => entry.id === previousId);
        position = previous >= 0 ? previous + 1 : index;
      }
      current.items.splice(position, 0, item);
      return current;
    });
    if (restored.ok) onRestore(restored.result, item);
    return restored.ok;
  }, () => {
    // The orphan grace period protects undo in another record that shares the photo.
    if (item.photos?.length) tidyPhotos();
  });
}

function bindField(control, listId, key, entryId) {
  control.addEventListener('input', () => {
    const value = control.value;
    pending.set(JSON.stringify([listId, entryId, key]), current => {
      const list = getById(current, listId);
      const entry = entryId ? getEntry(list, entryId) : list;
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

function isCheckItem(item) {
  return !item.section && (item.text.trim() || item.note.trim() || item.photos?.length);
}

function groupItems(items) {
  const groups = [{ section: null, items: [] }];
  for (const item of items) {
    if (item.section) groups.push({ section: item, items: [] });
    else groups.at(-1).items.push(item);
  }
  return groups;
}

function sectionEnd(items, sectionId) {
  const section = sectionId ? getById(items, sectionId) : null;
  if (section && !section.section) throw new Error('追加先の区分が見つかりません。');
  const start = section ? items.indexOf(section) + 1 : 0;
  const next = items.findIndex((item, index) => index >= start && item.section);
  return next < 0 ? items.length : next;
}

function recordGroups(list, { includeEmptySections = false } = {}) {
  return groupItems(list.items.filter(item => item.section || isCheckItem(item)))
    .filter(group => group.items.length || (includeEmptySections && group.section));
}

function sectionTitle(section) {
  return section.text.trim() || '無題の区分';
}

function itemText(item) {
  return item.text.trim() || '項目名未入力';
}

function measure(list) {
  const items = list.items.filter(isCheckItem);
  const total = items.length;
  const done = items.filter(item => item.done).length;
  const rounded = total ? Math.round(done / total * 100) : 0;
  const percent = done < total ? Math.min(99, rounded) : rounded;
  const count = done + ' / ' + total + ' 項目完了';
  return { total, done, percent, count, text: count + '（' + percent + '%）' };
}

function reportBlockReason({ total, done }) {
  if (!total) return 'チェック項目を追加すると、報告書を作成できます。';
  if (done < total) return '残り' + (total - done) + '項目。すべてチェックすると報告書を作成できます。';
  return '';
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
    if (source.remarks) copy.remarks = { ...source.remarks, id: newId() };
    if (kind === 'duplicate') {
      copy.title = titleOf(source) + '（コピー）';
    } else {
      copy.template = false;
      copy.target = '';
      copy.date = today();
      copy.items.forEach(item => {
        item.done = false;
        delete item.photos;
      });
    }
    current.push(copy);
    return copy;
  });
  if (!ok) return;
  query = '';
  open(list.template || kind === 'duplicate' ? 'edit' : 'record', list.id);
  notify('作成しました');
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
  }, () => releasePhotos(photoIdsForList(removed)));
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
      titleOf(list), list.target, list.description, list.date, list.remarks?.text ?? '',
      ...list.items.flatMap(item => [item.text, item.note])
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
        taskButton('JSON出力', () => exportListJson(list.id), { workingLabel: '出力中…' }),
        button('削除', () => deleteList(list.id), 'danger')));
      cards.append(card);
    }
    syncBusy();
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
  const target = area(list.target, 2, '案件名・場所など');
  const date = input(list.date, 'date');
  bindField(target, list.id, 'target');
  bindField(date, list.id, 'date');
  return container('div', 'metadata', field('対象名', target), field('実施日', date));
}

function renderEditor(initial) {
  const id = initial.id;
  const title = input(initial.title, 'text', '例：作業完了チェック');
  const description = area(initial.description, 2);
  bindField(title, id, 'title');
  bindField(description, id, 'description');

  const entries = node('div', undefined, 'editor-entries');
  const bulkPanels = new Map();
  const listButton = button('‹ 一覧へ', () => open());
  const actions = container('div', 'row top-actions', listButton);
  if (!initial.template) actions.append(button('実施記録を開く', () => open('record', id), 'primary'));
  const top = container('section', 'card record-header',
    heading(initial.template ? 'テンプレートの編集' : 'チェックリストの編集'),
    node('p', '変更は自動保存されます。', 'hint'),
    field('タイトル', title), field('説明', description));
  if (!initial.template) top.append(recordFields(initial));

  const stopDrag = bindEditorDrag(entries, findDrop, moveByDrag);

  function editorEntry(item, label, control, ...children) {
    const handle = node('span', undefined, 'editor-drag-handle');
    handle.title = 'ドラッグして並べ替え';
    handle.setAttribute('aria-hidden', 'true');
    handle.addEventListener('touchstart', event => {
      if (event.touches.length === 1) event.preventDefault();
    }, { passive: false });
    const heading = container('div', 'editor-entry-heading', field(label, control), handle);
    const entry = container('div', 'editor-entry ' + (item.section ? 'editor-section' : 'editor-item'),
      heading, ...children);
    entry.dataset.reorderId = item.id;
    return entry;
  }

  function drawItems(focusId, moveDirection = 0) {
    const list = lists.find(list => list.id === id);
    if (!list) { open(); return; }
    stopDrag();
    entries.replaceChildren();
    const groups = groupItems(list.items);
    const positions = new Map(list.items.map((item, index) => [item.id, index]));
    let focus;
    groups.forEach(({ section, items }, groupIndex) => {
      if (!section && !items.length && groups.length > 1) return;
      const block = node('div', undefined, 'editor-group');
      if (section) {
        block.dataset.reorderId = section.id;
        const name = input(section.text, 'text', '例：作業前の確認');
        const up = moveButton(section, -1, groupIndex > 1);
        const down = moveButton(section, 1, groupIndex < groups.length - 1);
        bindField(name, id, 'text', section.id);
        block.append(editorEntry(section, '区分名', name,
          container('div', 'row item-actions', up, down,
            button('見出しを削除', () => deleteItem(section.id), 'danger'))));
        if (section.id === focusId) {
          const arrows = moveDirection < 0 ? [up, down] : [down, up];
          focus = moveDirection ? arrows.find(arrow => !arrow.disabled) : name;
        }
      } else if (groups.length > 1) {
        block.append(node('h3', '見出しなし'));
      }

      for (const item of items) {
        const index = positions.get(item.id);
        const name = input(item.text);
        const note = area(item.note, 1);
        bindField(name, id, 'text', item.id);
        bindField(note, id, 'note', item.id);
        block.append(editorEntry(item, '項目名', name, field('備考', note), noteLinks(note),
          container('div', 'row item-actions',
            moveButton(item, -1, index > 0), moveButton(item, 1, index < list.items.length - 1),
            button('ここから区分', () => addOne(true, all => all.indexOf(getById(all, item.id)))),
            button('削除', () => deleteItem(item.id), 'danger'))));
        if (item.id === focusId) focus = name;
      }

      const end = all => sectionEnd(all, section?.id);
      block.append(container('div', 'row editor-group-end', button('＋ 項目', () => addOne(false, end), 'accent')),
        groupBulk(section?.id, end));
      entries.append(block);
    });
    focus?.focus();
  }

  function afterEntry(entry) {
    return entry.nextElementSibling?.dataset.reorderId ?? entry.parentElement.nextElementSibling?.dataset.reorderId ?? null;
  }

  function findDrop(source, hit, y) {
    const group = hit?.closest('.editor-group');
    if (group?.parentElement !== entries) return null;
    const section = source.classList.contains('editor-section');
    if (section && !group.dataset.reorderId) return null;
    const entry = hit.closest('.editor-entry');
    const anchor = section ? group : entry ?? group.querySelector('.editor-group-end');
    const rect = anchor.getBoundingClientRect();
    const before = (!section && !entry) || y < rect.top + rect.height / 2;
    let beforeId;
    let afterSource;
    if (section) {
      beforeId = (before ? group : group.nextElementSibling)?.dataset.reorderId ?? null;
      afterSource = source.parentElement.nextElementSibling?.dataset.reorderId ?? null;
    } else {
      beforeId = before && entry ? entry.dataset.reorderId : afterEntry(anchor);
      afterSource = afterEntry(source);
    }
    if (beforeId === source.dataset.reorderId || beforeId === afterSource) return null;
    return { anchor, before, beforeId };
  }

  function moveByDrag(source, beforeId) {
    const itemId = source.dataset.reorderId;
    const { ok, result } = updateList(id, list => {
      const { items } = list;
      const item = getById(items, itemId);
      const start = items.indexOf(item);
      const nextSection = item.section ? items.findIndex((entry, index) => index > start && entry.section) : start + 1;
      const end = nextSection < 0 ? items.length : nextSection;
      const destination = beforeId === null ? items.length : items.indexOf(getById(items, beforeId));
      if (destination >= start && destination <= end) return;
      const moved = items.splice(start, end - start);
      items.splice(destination < start ? destination : destination - moved.length, 0, ...moved);
      return item.section ? '区分' : '項目';
    });
    if (!ok || !result) return;
    drawItems();
    notify(result + 'を移動しました');
    if (!reduceMotion.matches) {
      const moved = [...entries.querySelectorAll('.editor-entry')].find(entry => entry.dataset.reorderId === itemId);
      moved?.animate([{ opacity: .55 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
    }
  }

  function groupBulk(sectionId, insertAt) {
    if (!bulkPanels.has(sectionId)) {
      const bulk = area('', 4, '1行に1項目');
      const panel = container('details', 'bulk',
        node('summary', '複数行から一括追加'), field('追加する項目', bulk),
        button('入力した行を追加', () => {
          const lines = bulk.value.split(/\r\n|\r|\n/).map(line => line.trim()).filter(Boolean);
          if (lines.length && addItems(lines.map(line => newItem(line)), insertAt)) bulk.value = '';
        }));
      bulkPanels.set(sectionId, panel);
    }
    return bulkPanels.get(sectionId);
  }
  function moveButton(item, direction, enabled) {
    const up = direction < 0;
    const arrow = up ? '↑' : '↓';
    const control = button(item.section ? '区分 ' + arrow : arrow, () => moveItem(item.id, direction));
    control.setAttribute('aria-label', (item.section ? '区分を' : '') + (up ? '上へ移動' : '下へ移動'));
    control.disabled = !enabled;
    return control;
  }
  function addItems(items, insertAt, focusId) {
    if (!updateList(id, list => list.items.splice(insertAt(list.items), 0, ...items)).ok) return false;
    drawItems(focusId);
    saveNotice();
    return true;
  }
  function addOne(section, insertAt) {
    const item = newItem('', section);
    addItems([item], insertAt, item.id);
  }
  function moveItem(itemId, direction) {
    const { ok, result: movedSection } = updateList(id, list => {
      const item = getById(list.items, itemId);
      if (item.section) {
        const [ungrouped, ...sections] = groupItems(list.items);
        const index = sections.findIndex(group => group.section.id === itemId);
        const next = index + direction;
        if (next < 0 || next >= sections.length) return;
        [sections[index], sections[next]] = [sections[next], sections[index]];
        list.items = [...ungrouped.items, ...sections.flatMap(group => [group.section, ...group.items])];
        return true;
      }
      const index = list.items.indexOf(item);
      const next = index + direction;
      if (next < 0 || next >= list.items.length) return;
      [list.items[index], list.items[next]] = [list.items[next], list.items[index]];
    });
    if (ok) {
      drawItems(itemId, movedSection ? direction : 0);
      if (movedSection) notify('区分を移動しました');
      else saveNotice();
    }
  }
  function deleteItem(itemId) {
    removeItemWithUndo(id, itemId, {
      onRemove: () => drawItems(),
      onRestore() {
        if (entries.isConnected) drawItems(itemId);
        else if (selectedList()?.id === id) render();
        else refreshList?.();
      }
    });
  }

  const addSection = button('＋ 区分を追加', () => addOne(true, items => items.length));
  const structure = container('section', 'card',
    container('div', 'row editor-heading', node('h2', '項目と区分'), addSection), entries);
  app.append(actions, top, structure, container('section', 'card', remarksPanel(id)));
  drawItems();
}

function clearPhotoUrls(urls) {
  for (const url of urls.values()) URL.revokeObjectURL(url);
  urls.clear();
}

function photoPanel(listId, initial, title, pasteTarget, ...actions) {
  const entryId = initial.id;
  const gallery = node('div', undefined, 'photo-grid');
  const status = node('span', undefined, 'photo-status hint');
  status.setAttribute('role', 'status');
  const upload = input('', 'file');
  upload.accept = 'image/*';
  upload.multiple = true;
  upload.dataset.task = '';
  upload.setAttribute('aria-label', title + ' の写真を追加');
  upload.addEventListener('change', () => {
    const files = [...upload.files];
    upload.value = '';
    void attachPhotos(files);
  });
  pasteTarget.addEventListener('paste', event => {
    const files = [...(event.clipboardData?.files ?? [])].filter(file => file.type.startsWith('image/'));
    if (!files.length) return;
    event.preventDefault();
    void attachPhotos(files);
  });
  const picker = container('label', 'file', node('span', '写真を追加'), upload);
  const controls = container('div', 'row photo-actions', picker, status, ...actions);
  const panel = container('div', 'photo-panel', controls, gallery);
  let renderVersion = 0;

  function latestIds() {
    const list = lists.find(list => list.id === listId);
    const entry = list?.remarks?.id === entryId ? list.remarks : list?.items.find(item => item.id === entryId);
    return entry?.photos ?? [];
  }

  async function attachPhotos(files) {
    if (!files.length || busy) return;
    const task = runTask(() => attach(files));
    photoWrite = task;
    try { await task; } finally { if (photoWrite === task) photoWrite = undefined; }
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
        const entry = getEntry(list, entryId);
        entry.photos = [...(entry.photos ?? []), ...ids];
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
        const entry = getEntry(list, entryId);
        const ids = entry.photos ?? [];
        const position = ids.indexOf(id);
        if (position < 0) throw new Error('写真が見つかりません。');
        entry.photos = ids.filter(photoId => photoId !== id);
        return position;
      });
      if (!removed.ok) return;
      void draw(latestIds());
      offerUndo('写真を削除しました', () => {
        const restored = updateList(listId, list => {
          const entry = getEntry(list, entryId);
          const ids = entry.photos ?? [];
          if (!ids.includes(id)) ids.splice(removed.result, 0, id);
          entry.photos = ids;
        }).ok;
        if (restored) {
          if (panel.isConnected) void draw(latestIds());
          else if (selectedList()?.id === listId) render();
        }
        return restored;
      }, () => {
        const selected = selectedList();
        if (!selected || !photoIdsForList(selected).includes(id)) {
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

function remarksPanel(listId) {
  const panel = node('div', undefined, 'remarks-panel');

  function addRemarks() {
    if (busy || !updateList(listId, list => { list.remarks ??= { id: newId(), text: '' }; }).ok) return;
    draw()?.focus();
    saveNotice();
  }

  function removeRemarks(id) {
    if (busy) return;
    const { ok, result: remarks } = updateList(listId, list => {
      const entry = list.remarks;
      if (entry?.id !== id) throw new Error('備考欄が見つかりません。');
      delete list.remarks;
      return entry;
    });
    if (!ok) return;
    draw()?.focus();
    offerUndo('備考欄を削除しました', () => {
      const restored = updateList(listId, list => {
        if (list.remarks) throw new Error('すでに別の備考欄があります。');
        list.remarks = remarks;
      }).ok;
      if (restored) {
        if (panel.isConnected) draw();
        else if (selectedList()?.id === listId) render();
        else refreshList?.();
      }
      return restored;
    }, () => releasePhotos(remarks.photos));
  }

  function draw() {
    const remarks = lists.find(list => list.id === listId)?.remarks;
    if (!remarks) {
      const add = button('＋ 備考欄を追加', addRemarks, 'accent');
      add.dataset.task = '';
      syncTask(add);
      panel.replaceChildren(add);
      return add;
    }

    const label = '報告書の備考';
    const note = area(remarks.text, 3, '特記事項などを入力');
    const remove = button('備考欄を削除', () => removeRemarks(remarks.id), 'danger');
    const help = node('p', 'コピーした画像は備考欄に貼り付けられます。', 'hint');
    help.id = 'remarks-photo-help';
    note.setAttribute('aria-label', label);
    note.setAttribute('aria-describedby', help.id);
    remove.dataset.task = '';
    bindField(note, listId, 'text', remarks.id);
    panel.replaceChildren(container('div', 'remarks-body',
      container('div', 'row remarks-heading', node('h3', label), remove),
      note, noteLinks(note), photoPanel(listId, remarks, label, note), help));
    syncBusy();
    return note;
  }

  draw();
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

function recordItemAdder(id, onAdded) {
  const title = node('h2', '項目を追加');
  title.id = 'record-add-title';
  const name = input('', 'text', '例：車種固有の表示を確認');
  name.required = true;
  const nameField = field('項目名', name);
  const sectionName = input('', 'text', '例：車種別の確認');
  sectionName.required = true;
  const sectionNameField = field('区分名', sectionName);
  const section = node('select');
  const sectionField = field('追加先の区分', section);
  const error = node('p', '', 'error');
  error.hidden = true;
  error.setAttribute('role', 'alert');
  const submit = node('button', '追加する', 'primary');
  submit.type = 'submit';
  let addingSection = false;
  const changeMode = button('＋ 区分を追加', () => setMode(!addingSection).focus(), 'accent');
  const cancel = button('キャンセル', () => dialog.close());
  const form = container('form', undefined, nameField, sectionNameField, sectionField, error,
    container('div', 'row record-add-actions', cancel, submit));
  const dialog = container('dialog', undefined, container('div', 'row editor-heading', title, changeMode), form);
  dialog.setAttribute('aria-labelledby', title.id);
  for (const field of [name, sectionName]) {
    field.addEventListener('input', () => { submit.disabled = !field.value.trim(); });
  }

  function setMode(sectionMode) {
    addingSection = sectionMode;
    title.textContent = sectionMode ? '区分を追加' : '項目を追加';
    changeMode.textContent = sectionMode ? '項目に戻る' : '＋ 区分を追加';
    nameField.hidden = sectionMode;
    name.disabled = sectionMode;
    sectionNameField.hidden = !sectionMode;
    sectionName.disabled = !sectionMode;
    sectionField.hidden = sectionMode || section.options.length < 2;
    const active = sectionMode ? sectionName : name;
    submit.disabled = !active.value.trim();
    error.hidden = true;
    return active;
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const text = (addingSection ? sectionName : name).value.trim();
    if (!text || busy) return;
    const item = newItem(text, addingSection);
    const { ok, result: list } = updateList(id, current => {
      if (current.template) throw new Error('実施記録を開き直してください。');
      const position = item.section ? current.items.length : sectionEnd(current.items, section.value);
      current.items.splice(position, 0, item);
      return current;
    });
    if (!ok) {
      error.textContent = $('error-message').textContent;
      error.hidden = false;
      return;
    }
    dialog.close();
    onAdded(list, item);
    notify(item.section ? '区分を追加しました' : '項目を追加しました');
  });

  const control = button('＋ 項目を追加', () => {
    const list = selectedList();
    if (!list || busy) return;
    const sections = list.items.filter(item => item.section);
    section.replaceChildren(new Option('区分なし', ''),
      ...sections.map(item => new Option(sectionTitle(item), item.id)));
    section.value = sections.at(-1)?.id ?? '';
    name.value = '';
    sectionName.value = '';
    const active = setMode(false);
    dialog.showModal();
    active.focus();
  }, 'accent record-add-button');
  control.dataset.task = '';
  control.setAttribute('aria-haspopup', 'dialog');
  return { control, dialog };
}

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
  let groups = [];
  const entries = new Map();

  function drawGroups(list) {
    groups = recordGroups(list, { includeEmptySections: true }).map(({ section, items }, index) => {
      const element = node('section', undefined, 'record-group');
      let title;
      let count;
      if (section) {
        title = node('h3', sectionTitle(section));
        title.id = 'record-section-' + index;
        title.tabIndex = -1;
        count = node('span', undefined, 'section-count');
        element.setAttribute('aria-labelledby', title.id);
        element.append(container('header', 'section-heading', title, count));
      }
      for (const item of items) element.append(entries.get(item.id)?.entry ?? recordItem(item));
      return { element, count, title, sectionId: section?.id, ids: items.map(item => item.id) };
    });
    sections.replaceChildren(...groups.map(group => group.element));
  }

  function recordItem(item) {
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
    const remove = button('項目を削除', () => deleteRecordItem(item.id), 'danger record-item-remove');
    remove.setAttribute('aria-label', '「' + text + '」を削除');
    remove.dataset.task = '';
    const entry = container('div', 'record-item', label, noteField, noteLinks(note), photoPanel(id, item, text, note, remove));
    entries.set(item.id, { entry, control, complete });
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
    return entry;
  }
  function deleteRecordItem(itemId) {
    removeItemWithUndo(id, itemId, {
      recordOnly: true,
      onRemove(list) {
        const ordered = groups.flatMap(group => group.ids);
        entries.delete(itemId);
        drawGroups(list);
        updateChecks();
        focusNextItem(itemId, ordered);
      },
      onRestore(list) {
        if (sections.isConnected) {
          drawGroups(list);
          updateChecks();
          const restored = entries.get(itemId);
          if (restored && !restored.entry.hidden) restored.control.focus({ preventScroll: true });
        } else if (selectedList()?.id === id) render();
        else refreshList?.();
      }
    });
  }
  function initialItemState(itemId) {
    return selectedList()?.items.find(item => item.id === itemId)?.done ?? false;
  }
  function focusNextItem(itemId, ordered = groups.flatMap(group => group.ids)) {
    const index = ordered.indexOf(itemId);
    const nearest = [...ordered.slice(index + 1), ...ordered.slice(0, index).reverse()]
      .map(id => entries.get(id)).find(item => item?.entry.isConnected && !item.entry.hidden);
    const fallback = only.disabled ? addItem.control : only;
    (nearest?.control ?? fallback).focus({ preventScroll: true });
  }
  function updateChecks() {
    const list = selectedList();
    if (!list) { open(); return; }
    const { total, done } = meter.update(list);
    const states = new Map(list.items.map(item => [item.id, item.done]));
    reset.disabled = !done;
    only.disabled = !total;
    const blocked = reportBlockReason({ total, done });
    for (const control of [pdfButton, attachmentButton]) {
      control.toggleAttribute('data-task-blocked', !!blocked);
      syncTask(control);
    }
    if (reportHint.textContent !== blocked) reportHint.textContent = blocked;
    let visible = 0;
    for (const group of groups) {
      let groupVisible = 0;
      let groupDone = 0;
      for (const itemId of group.ids) {
        const item = entries.get(itemId);
        const checked = states.get(itemId);
        item.control.checked = !!checked;
        item.complete.hidden = !checked;
        item.entry.classList.toggle('is-done', !!checked);
        item.entry.hidden = checked === undefined || (only.checked && checked);
        if (!item.entry.hidden) groupVisible++;
        if (checked) groupDone++;
      }
      group.element.hidden = group.ids.length > 0 && groupVisible === 0;
      if (group.count) group.count.textContent = group.ids.length ? groupDone + ' / ' + group.ids.length + ' 完了' : '項目なし';
      visible += groupVisible;
    }
    empty.hidden = visible > 0;
    empty.firstElementChild.textContent = total ? '未完了の項目はありません。' : 'チェック項目はまだありません。';
  }

  only.addEventListener('change', updateChecks);
  const reportTitle = heading('作業報告書');
  const pdfButton = taskButton('報告書PDFを作成', control => exportPdf(id, control), {
    workingLabel: 'PDFを作成中…', className: 'primary', completeLabel: 'PDFを作成しました'
  });
  const attachmentButton = taskButton('添付用PDF（4MB以下）', control => exportPdf(id, control, true), {
    workingLabel: '添付用PDFを作成中…', className: 'accent', completeLabel: '添付用PDFを作成しました'
  });
  const reportHint = node('p', '', 'hint report-requirement');
  reportHint.id = 'report-requirement';
  reportHint.setAttribute('role', 'status');
  pdfButton.setAttribute('aria-describedby', reportHint.id);
  attachmentButton.setAttribute('aria-describedby', reportHint.id);
  const report = container('section', 'card report-actions', reportTitle, remarksPanel(id), reportHint,
    container('div', 'report-buttons', pdfButton, attachmentButton));
  const jumpToReport = button('報告書へ', () => {
    const behavior = reduceMotion.matches ? 'auto' : 'smooth';
    report.scrollIntoView({ behavior, block: 'start' });
    reportTitle.focus({ preventScroll: true });
  }, 'report-link');
  const addItem = recordItemAdder(id, (list, item) => {
    drawGroups(list);
    updateChecks();
    if (item.section) {
      const group = groups.find(group => group.sectionId === item.id);
      group.element.scrollIntoView({ block: 'center' });
      group.title.focus({ preventScroll: true });
      return;
    }
    const added = entries.get(item.id);
    added.entry.scrollIntoView({ block: 'center' });
    added.control.focus({ preventScroll: true });
  });
  drawGroups(initial);
  app.append(
    container('div', 'row top-actions', button('‹ 一覧へ', () => open()),
      container('div', 'row', button('編集', () => open('edit', id)), jumpToReport)),
    container('section', 'card record-header', heading(titleOf(initial)),
      ...(initial.description ? [node('p', initial.description, 'description')] : []), recordFields(initial)),
    container('div', 'card record-progress', meter.element, addItem.control),
    container('section', 'record-content', container('div', 'card row checklist-controls', filter, reset), sections, empty),
    report, addItem.dialog);
  updateChecks();
}

function syncTask(control) {
  control.disabled = busy || control.hasAttribute('data-task-complete') || control.hasAttribute('data-task-blocked');
}

function syncBusy() {
  document.querySelectorAll('[data-task]').forEach(syncTask);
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
    const completed = await runTask(() => action(control), control, workingLabel);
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

function reportFilename(title, createdAt) {
  const date = today(createdAt).replaceAll('-', '');
  const time = [createdAt.getHours(), createdAt.getMinutes()].map(value => String(value).padStart(2, '0')).join('');
  return titledFilename(title, `作業報告書_${date}_${time}.pdf`);
}

function titledFilename(title, suffix) {
  const safeTitle = title.replace(/[\x00-\x1f\\/:*?"<>|]+/g, '_');
  const encoder = new TextEncoder();
  let remainingBytes = 255 - encoder.encode(suffix).length;
  let filename = '';
  for (const character of safeTitle) {
    remainingBytes -= encoder.encode(character).length;
    if (remainingBytes < 0 || filename.length + character.length > 80) break;
    filename += character;
  }
  return filename + suffix;
}

function completedRecord(id) {
  const list = getById(readLists(), id);
  const reason = reportBlockReason(measure(list));
  if (reason) throw new Error(reason);
  return list;
}

async function exportPdf(id, control, attachment = false) {
  const list = completedRecord(id);
  const title = titleOf(list);
  const groups = recordGroups(list).map(({ section, items }) => ({
    title: section ? sectionTitle(section) : '',
    items: items.map(item => ({ ...item, text: itemText(item) }))
  }));
  const metadata = [
    list.target.trim() && '対象名：' + list.target,
    list.date && '実施日：' + list.date
  ].filter(Boolean);
  const attachments = groups.flatMap(group => group.items);
  if (list.remarks) attachments.push(list.remarks);
  const files = await readAttachedPhotos(attachments);
  try {
    const data = { title, description: list.description, metadata, groups, remarks: list.remarks };
    const pdf = await createPdf(data, files, percent => {
      const progress = percent + '%';
      if (control.style.getPropertyValue('--task-progress') === progress) return;
      control.dataset.taskProgress = '';
      control.style.setProperty('--task-progress', progress);
      control.textContent = 'PDFを作成中… ' + progress;
    }, {
      maxBytes: attachment ? ATTACHMENT_LIMIT : undefined,
      onCompress() {
        delete control.dataset.taskProgress;
        control.style.removeProperty('--task-progress');
        control.textContent = '4MB以下に調整中…';
      }
    });
    completedRecord(id);
    download(pdf, reportFilename(title, new Date()));
    notify(attachment ? '添付用PDFを作成しました（' + (pdf.size / 1_000_000).toFixed(2) + ' MB）' : '報告書PDFを作成しました');
  } finally {
    delete control.dataset.taskProgress;
    control.style.removeProperty('--task-progress');
  }
}

async function exportListJson(id) {
  const payload = { type: 'worktools_checklists', ...await exportChecklists(id) };
  const list = payload.lists[0];
  const createdAt = new Date();
  const date = today(createdAt).replaceAll('-', '');
  const time = [createdAt.getHours(), createdAt.getMinutes(), createdAt.getSeconds()].map(value => String(value).padStart(2, '0')).join('');
  const kind = list.template ? 'テンプレート' : 'チェックリスト';
  const filename = titledFilename(titleOf(list), `_${kind}_${date}_${time}.json`);
  download(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), filename);
  notify('JSONを書き出しました');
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
