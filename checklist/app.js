import {
  CHECKLIST_KEY, exportChecklists, readLists, validateChecklistBackup, writeLists
} from './store.js';
import { createPdf } from './pdf.js';

const $ = id => document.getElementById(id);
const app = $('app');
const pending = new Map();
const undoActions = [];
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
  return { control, caption, label };
}

function heading(text) {
  const element = node('h2', text);
  element.tabIndex = -1;
  return element;
}

function notify(message) {
  clearTimeout(saveTimer);
  clearTimeout(toastTimer);
  $('toast').hidden = false;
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
  notify(message);
}

function displayUndo() {
  const action = undoActions.at(-1);
  $('undo').hidden = !action;
  if (action) $('undo-message').textContent = action.message;
}

function offerUndo(message, restore) {
  const action = { message, restore };
  undoActions.push(action);
  displayUndo();
  setTimeout(() => {
    const index = undoActions.indexOf(action);
    if (index >= 0) undoActions.splice(index, 1);
    displayUndo();
  }, 10000);
}

$('undo-button').onclick = () => {
  const action = undoActions.at(-1);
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
window.__toolBeforeLeave = () => {
  if (pending.size && !flushFields()) throw new Error('チェックリストの保存に失敗しました');
};
window.addEventListener('beforeunload', event => {
  if (pending.size) {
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

function open(screen = 'list', id, replace = false) {
  if (!flushFields()) return;
  const url = new URL(location.href);
  url.hash = id ? screen + '/' + encodeURIComponent(id) : '';
  if (url.href !== location.href) {
    if (replace) history.replaceState(null, '', url);
    else history.pushState(null, '', url);
  }
  render();
  window.scrollTo(0, 0);
  app.querySelector('h2')?.focus({ preventScroll: true });
}

function render() {
  const selected = selectedList();
  view = selected && !loadFailed ? (location.hash.startsWith('#edit/') || selected.template ? 'edit' : 'record') : 'list';
  if (view !== 'list') tab = selected.template ? 'template' : 'record';
  refreshList = undefined;
  app.replaceChildren();
  $('backup').hidden = view !== 'list';
  if (view === 'edit') renderEditor(selected);
  else if (view === 'record') renderRecord(selected);
  else renderList();
  syncBusy();
}

window.addEventListener('popstate', () => {
  if (flushFields()) render();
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
  return list.items.filter(item => item.text.trim() || (!item.section && item.note.trim()));
}

function itemText(item) {
  return item.text.trim() || '項目名未入力';
}

function measure(list) {
  const items = itemsOf(list).filter(item => !item.section);
  const total = items.length;
  const done = items.filter(item => item.done).length;
  const percent = total ? Math.round(done / total * 100) : 0;
  return { total, done, percent, text: done + ' / ' + total + ' 項目完了（' + percent + '%）' };
}

function progress() {
  const caption = node('p', undefined, 'progress-text');
  const bar = node('div', undefined, 'progress-bar');
  const track = container('div', 'progress', bar);
  track.setAttribute('role', 'progressbar');
  track.setAttribute('aria-label', 'チェックリストの進捗');
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');
  return {
    element: container('div', 'progress-group', caption, track),
    update(list) {
      const status = measure(list);
      caption.textContent = status.text;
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
  });
}

function searchValue(text) {
  return text.normalize('NFKC').toLocaleLowerCase('ja');
}

function renderList() {
  const search = input(query, 'search', 'タイトル・対象名・項目など');
  const create = button('＋ 新規作成', makeList, 'primary');
  const recordTab = button('実施記録', () => switchTab('record'));
  const templateTab = button('テンプレート', () => switchTab('template'));
  const cards = node('div', undefined, 'list-cards');
  search.addEventListener('input', () => { query = search.value; draw(); });

  function switchTab(value) {
    tab = value;
    draw();
  }
  function draw() {
    const template = tab === 'template';
    recordTab.setAttribute('aria-pressed', !template);
    templateTab.setAttribute('aria-pressed', template);
    create.textContent = template ? '＋ テンプレートを作成' : '＋ 新規作成';
    create.disabled = loadFailed;
    cards.replaceChildren();
    if (loadFailed) return;
    const term = searchValue(query.trim());
    const matches = lists.filter(list => list.template === template && (!term || [
      titleOf(list), list.target, list.description, list.date, ...list.items.flatMap(item => [item.text, item.note])
    ].some(text => searchValue(text).includes(term)))).sort((a, b) => b.updated.localeCompare(a.updated));

    for (const list of matches) {
      const card = container('article', 'card', node('h3', titleOf(list)));
      const metadata = list.template ? measure(list).total + ' 項目' : [list.target, list.date].filter(Boolean).join(' ・ ');
      if (metadata) card.append(node('p', metadata, 'hint'));
      if (!list.template) {
        const meter = progress();
        meter.update(list);
        card.append(meter.element);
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
      cards.append(container('div', 'card', node('p', message, 'hint')));
    }
  }

  app.append(container('div', 'row list-toolbar',
    container('div', 'switcher', recordTab, templateTab), create),
  field('チェックリストを検索', search), cards);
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
  const top = container('section', 'card',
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
    });
  }

  const add = container('div', 'row', button('＋ 項目', () => addOne(false)), button('＋ 見出し', () => addOne(true)));
  const bulkPanel = container('details', 'bulk',
    node('summary', '複数行から一括追加'), field('追加する項目', bulk), button('入力した行を追加', addBulk));
  app.append(actions, top, container('section', 'card', node('h2', '項目'), entries, add, bulkPanel));
  drawItems();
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
  });
  const empty = node('p', undefined, 'hint');
  const groups = [];
  let group = addGroup();
  const entries = new Map();
  for (const item of itemsOf(initial)) {
    if (item.section) {
      group = addGroup(item.text);
      continue;
    }
    const text = itemText(item);
    const { control, caption, label } = checkbox(item.done, text);
    const note = area(item.note, 1, '備考（任意）');
    note.setAttribute('aria-label', text + ' の備考');
    bindField(note, id, 'note', item.id);
    const entry = container('div', 'record-item', label, note);
    entries.set(item.id, { entry, control, caption });
    group.ids.push(item.id);
    group.element.append(entry);
    control.addEventListener('change', () => {
      const before = initialItemState(item.id);
      const checked = control.checked;
      if (updateList(id, list => { getById(list.items, item.id).done = checked; }).ok) {
        updateChecks();
        if (entry.hidden && document.activeElement === control) only.focus();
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
        item.caption.classList.toggle('done', !!checked);
        item.entry.hidden = checked === undefined || (only.checked && checked);
        if (!item.entry.hidden) groupVisible++;
      }
      group.element.hidden = only.checked && groupVisible === 0;
      visible += groupVisible;
    }
    empty.hidden = visible > 0;
    empty.textContent = total ? '未完了の項目はありません。' : '編集画面から項目を追加できます。';
  }

  only.addEventListener('change', updateChecks);
  app.append(
    container('div', 'row top-actions', button('‹ 一覧へ', () => open()),
      button('編集', () => open('edit', id))),
    container('section', 'card', heading(titleOf(initial)),
      ...(initial.description ? [node('p', initial.description, 'description')] : []), recordFields(initial), meter.element),
    container('section', 'card', container('div', 'row checklist-controls', filter, reset), sections, empty),
    container('div', 'row output-actions',
      taskButton('PDFを保存', 'PDFを作成中…', exportPdf, 'primary'),
      taskButton('印刷', '印刷', () => { if (preparePrint()) window.print(); }),
      taskButton('テキストをコピー', 'コピー中…', copyText),
      button('テンプレートに保存', () => copyList(id, 'template'))));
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

function preparePrint() {
  const output = $('print');
  output.replaceChildren();
  document.body.classList.remove('print-record');
  if (view !== 'record' || !flushFields()) return false;
  try {
    const { title, description, metadata, summary, items } = documentData();
    output.append(node('h1', title));
    metadata.forEach(line => output.append(node('p', line)));
    if (description) output.append(node('p', description));
    output.append(node('p', summary, 'print-summary'));
    for (const item of items) {
      if (item.section) {
        output.append(node('h2', item.text));
      } else {
        const entry = container('div', 'print-item',
          node('p', item.text, 'print-item-text'), node('span', item.done ? '✓' : '', 'print-check'));
        if (item.note) entry.append(node('p', '備考：' + item.note, 'print-note'));
        output.append(entry);
      }
    }
    document.body.classList.add('print-record');
    return true;
  } catch (error) {
    showError(error.message);
    return false;
  }
}

window.addEventListener('beforeprint', preparePrint);

function syncBusy() {
  document.querySelectorAll('[data-task]').forEach(control => { control.disabled = busy; });
}

async function runTask(action, control, workingLabel) {
  if (busy || !flushFields()) return;
  busy = true;
  syncBusy();
  const label = control?.textContent;
  if (control && workingLabel) {
    control.textContent = workingLabel;
    control.setAttribute('aria-busy', 'true');
  }
  try {
    await action();
  } catch (error) {
    showError(error.message || '処理を完了できませんでした。');
  } finally {
    busy = false;
    syncBusy();
    if (control && workingLabel) {
      control.textContent = label;
      control.removeAttribute('aria-busy');
    }
  }
}

function taskButton(label, workingLabel, action, className) {
  const control = button(label, () => runTask(action, control, workingLabel), className);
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
  const pdf = await createPdf(data);
  download(pdf, title + '.pdf');
  notify('PDFを作成しました');
}

async function copyText() {
  const { title, metadata, summary, description, items } = documentData();
  const text = [
    title, ...metadata, description, summary,
    ...items.flatMap(item => item.section ? ['【' + item.text + '】']
      : [(item.done ? '☑ ' : '☐ ') + item.text, item.note && '備考：' + item.note])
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

$('export').onclick = () => runTask(() => {
  const payload = { type: 'worktools_checklists', ...exportChecklists() };
  download(new Blob([JSON.stringify(payload)], { type: 'application/json' }), 'checklists_' + today() + '.json');
  notify('バックアップを書き出しました');
});

$('import').onchange = async event => {
  const control = event.currentTarget;
  const file = control.files?.[0];
  if (!file) return;
  try {
    await runTask(async () => {
      if (file.size > 20 * 1024 * 1024) throw new Error('20MB以下のファイルを選んでください。');
      const backup = JSON.parse(await file.text());
      if (backup?.type !== 'worktools_checklists') throw new Error('チェックリスト専用のバックアップファイルを選んでください。');
      const restored = validateChecklistBackup(backup);
      if (!confirm('現在の実施記録とテンプレートを、バックアップ（' + restored.length + '件）で置き換えますか？')) return;
      writeLists(restored);
      lists = restored;
      loadFailed = false;
      $('error').hidden = true;
      undoActions.length = 0;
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
