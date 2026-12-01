import { chooseCards, makeStoryReader } from './stories.mjs';
import { createGame } from './game.mjs';
import { el, cardView, entryButton, cardOdds, messageFor } from './view.mjs';

const edition = './data/v04-2025/';
const saveKey = 'surechigai-v04';
const $ = id => document.getElementById(id);
const fmt = value => value.toLocaleString('ja-JP');
const totalCounts = counts => Object.values(counts).reduce((sum, number) => sum + number, 0);

async function request(path, format) {
  const response = await fetch(path.startsWith('./assets/') ? path : edition + path);
  if (!response.ok) throw Error('資料を読み込めません');
  return response[format]();
}
function browserStorage() {
  try { return window.localStorage; } catch { return null; }
}
function needsArchive(storage) {
  try {
    if (storage?.getItem('surechigai-v03')) return true;
    const saved = JSON.parse(storage?.getItem(saveKey) || 'null');
    return Boolean(saved && (Object.keys(saved.legacyCounts || {}).length ||
      saved.legacyHistory?.length || Object.keys(saved.counts || {}).some(id => !saved.latest?.[id])));
  } catch { return false; }
}
function tabFromHash() {
  if (location.hash === '#book') return 'book';
  return /^#about(?:-|$)/.test(location.hash) ? 'about' : 'draw';
}

function hasEncounters(state) {
  return state && (Object.keys(state.counts || {}).length > 0 ||
    Object.keys(state.legacyCounts || {}).length > 0 || Boolean(state.pending));
}

function recordsErased(event, before, after) {
  if (event.key === null || event.newValue === null) return true;
  if (typeof event.newValue === 'string') {
    // The store may already contain a later draw when this event reaches the page.
    try { return !hasEncounters(JSON.parse(event.newValue)) && hasEncounters(JSON.parse(event.oldValue)); }
    catch { /* Use the last valid states if the stored text was damaged. */ }
  }
  return hasEncounters(before) && !hasEncounters(after);
}

export async function start(options = {}) {
  const loadJSON = options.loadJSON || (path => request(path, 'json'));
  const loadHTML = options.loadHTML || (path => request(path, 'text'));
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  let model, legacy, game;
  try {
    [model, legacy] = await Promise.all([
      options.model ?? loadJSON('model.json'),
      needsArchive(storage) ? loadJSON('./assets/legacy.json') : { releaseId: 'v03', cards: {} }
    ]);
    const reader = makeStoryReader(model, loadJSON, options.nextIndex);
    game = createGame({ model, reader, storage, legacy, choose: options.choose || chooseCards,
      now: options.now, locks: options.locks });
  } catch {
    $('loadError').hidden = false;
    $('loadError').querySelector('span').textContent = '街の資料を読み込めませんでした。';
    $('reload').onclick = () => location.reload();
    return;
  }

  const cards = new Map(model.cards.map(card => [card.id, card]));
  const groups = new Map(model.groups.map(group => [group.id, group]));
  const legacyFor = new Map(Object.entries(model.legacyMap).map(([old, id]) => [id, old]));
  let batch = [], selected = 0, detail = null, filter = 'all', busy = false;
  let aboutRequest;
  let clearVersion = 0;
  $('modelYear').textContent = model.referenceYear + '年モデル';

  function update() {
    const state = game.getState();
    const unique = Object.keys(state.counts).length;
    const total = totalCounts(state.counts) + totalCounts(state.legacyCounts);
    $('tabCount').textContent = unique + '/' + cards.size;
    $('homeCount').textContent = total ? 'これまでに ' + fmt(total) + ' 人とすれ違いました' : 'まだ誰ともすれ違っていません';
    $('progressCount').textContent = unique + ' / ' + cards.size;
    $('progress').max = cards.size;
    $('progress').value = unique;
    $('bookTotal').textContent = 'これまでの出会い　' + fmt(total) + ' 回';
    $('reduce').checked = state.reduce;
    document.body.classList.toggle('quiet-motion', state.reduce);
    if (!game.isPersistent()) $('storageNote').textContent = options.storageNote || 'この環境では保存できないため、この画面を開いている間の記録です。';
    document.querySelectorAll('[data-draw]').forEach(button => { button.disabled = busy; });
    $('retryDraw').hidden = busy || !state.pending;
  }

  function renderBatch() {
    const chosen = batch[selected];
    $('landing').hidden = true;
    $('result').hidden = false;
    $('resultCard').replaceChildren(cardView(chosen, options.rateLabel));
    $('batch').hidden = batch.length <= 1;
    const buttons = batch.length <= 1 ? [] : batch.map((encounter, i) => {
      const s = encounter.snapshot;
      const note = (i + 1) + '人目' + (encounter.isNew ? '・初発見' : '');
      const button = entryButton(s.category, s.title, note, s.color, () => {
        selected = i;
        renderBatch();
        $('resultCard').scrollIntoView({ block: 'start' });
        $('resultCard').querySelector('h2').focus({ preventScroll: true });
      }, '「' + s.quote + '」');
      button.setAttribute('aria-pressed', String(i === selected));
      return button;
    });
    $('batchList').replaceChildren(...buttons);
  }

  async function draw(count) {
    if (busy) return;
    busy = true;
    update();
    $('drawStatus').textContent = '誰かの帰り道を、少しだけ。';
    try {
      batch = await game.draw(count);
      selected = 0;
      renderBatch();
      $('drawStatus').textContent = batch.length === 1 ? 'ひとりとすれ違いました。' : '10人とすれ違いました。初めての出会いは' + batch.filter(x => x.isNew).length + '種類。';
      if (tabFromHash() === 'draw') {
        window.scrollTo(0, 0);
        $('resultCard').querySelector('h2').focus({ preventScroll: true });
      } else if (tabFromHash() === 'book') renderBook();
    } catch (error) {
      $('drawStatus').textContent = error.name === 'AbortError' ? '' : '物語を読み込めませんでした。記録はそのままです。同じ出会いを読み直せます。';
    } finally {
      busy = false;
      update();
    }
  }

  function oldEncounter(id) {
    const snapshot = legacy.cards[id];
    return snapshot && { releaseId: 'v03', cardId: id, snapshot };
  }

  function showDetail(encounter, note = '') {
    if (!encounter?.snapshot) return;
    detail = encounter;
    $('modalContent').replaceChildren(cardView({ ...encounter, isNew: false }, options.rateLabel));
    $('modalNote').textContent = note;
    $('detailModal').showModal();
    $('detailModal').scrollTop = 0;
  }

  function renderBook() {
    const state = game.getState();
    const owned = model.cards.filter(card => state.counts[card.id] > 0);
    const knownGroups = model.groups.filter(group => owned.some(card => card.categoryId === group.id));
    if (!knownGroups.some(group => group.id === filter)) filter = 'all';
    const filters = owned.length ? [{ id: 'all', label: 'すべて' }, ...knownGroups].map(group => {
      const button = el('button', '', group.label);
      button.setAttribute('aria-pressed', String(filter === group.id));
      button.onclick = () => { filter = group.id; renderBook(); $('filters').querySelector('[aria-pressed=true]')?.focus(); };
      return button;
    }) : [];
    $('filters').replaceChildren(...filters);
    const entries = owned.filter(card => filter === 'all' || card.categoryId === filter).map(card => {
      const group = groups.get(card.categoryId);
      return entryButton(group.label, card.title, fmt(state.counts[card.id]) + '回', group.color, () => {
        const encounter = state.latest[card.id] || oldEncounter(legacyFor.get(card.id));
        const note = state.latest[card.id] ? 'このカードで最近出会った人です。' : '以前の版で出会ったときの記録です。';
        showDetail(encounter, note);
      }, cardOdds(card.rarity, 100 * card.weight / model.totalWeight, options.rateLabel));
    });
    // Empty slots carry no identity. The cards' order never determines an empty slot's position.
    if (filter === 'all') {
      for (let i = owned.length; i < cards.size; i++) entries.push(el('div', 'unknown', 'まだ会っていない人'));
    }
    $('collection').replaceChildren(...entries);
    $('breakdown').hidden = !knownGroups.length;
    $('statsLegend').replaceChildren(...knownGroups.map(group => {
      const encounters = owned.filter(c => c.categoryId === group.id).reduce((s,c) => s + state.counts[c.id], 0);
      const ratio = 100 * encounters / totalCounts(state.counts);
      const item = el('li', '', group.label + '　' + fmt(encounters) + '人　' + ratio.toFixed(1) + '%');
      item.style.setProperty('--category', group.color);
      return item;
    }));
    const history = [...state.history, ...state.legacyHistory].slice(0, 30);
    $('historyList').replaceChildren(...(history.length ? history.map(encounter => {
      const s = encounter.snapshot;
      const date = new Date(encounter.time).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      return entryButton(s.category, s.title, date, s.color, () => showDetail(encounter, date + ' の出会い'), '「' + s.quote + '」');
    }) : [el('p', 'quiet', 'まだ誰ともすれ違っていません。')]));
    const archived = Object.entries(state.legacyCounts);
    $('archive').hidden = !archived.length;
    $('archiveList').replaceChildren(...archived.flatMap(([id, count]) => {
      const old = oldEncounter(id);
      return old ? [entryButton('旧版', old.snapshot.title, fmt(count) + '回', old.snapshot.color, () => showDetail(old, '以前の版で出会った物語です。'))] : [];
    }));
  }

  async function showAbout() {
    if (!aboutRequest) {
      $('aboutBody').textContent = '計算の記録を開いています。';
      aboutRequest = Promise.all([loadHTML('about.html'), loadJSON('calculations.json')]).then(([fragment, calculations]) => {
        // The fragment is static editorial HTML shipped alongside this exact release.
        $('aboutBody').innerHTML = fragment;
        window.renderMethodology($('aboutBody'), model, calculations);
      }).catch(() => {
        aboutRequest = null;
        const retry = el('button', '', 'もう一度開く');
        retry.onclick = showAbout;
        $('aboutBody').replaceChildren(el('p', '', '計算の記録を読み込めませんでした。'), retry);
      });
    }
    await aboutRequest;
    if (tabFromHash() === 'about' && location.hash !== '#about') {
      document.getElementById(location.hash.slice(1))?.scrollIntoView();
    }
  }

  function showTab() {
    const tab = tabFromHash();
    for (const name of ['draw', 'book', 'about']) {
      const active = name === tab;
      $(name).hidden = !active;
      $('tab-' + name).tabIndex = active ? 0 : -1;
      $('tab-' + name).setAttribute('aria-selected', String(active));
    }
    if (tab === 'book') renderBook();
    if (tab === 'about') void showAbout();
    if (!location.hash.startsWith('#about-')) window.scrollTo(0, 0);
  }
  function navigate(id) {
    if (location.hash === '#' + id) showTab();
    else location.hash = id;
  }

  async function share(encounter) {
    if (!encounter) return;
    const version = clearVersion;
    const text = messageFor(encounter, options.rateLabel);
    if (navigator.share) {
      try { await navigator.share({ text }); return; }
      catch (error) { if (error.name === 'AbortError' || version !== clearVersion) return; }
    }
    $('copyStatus').textContent = '';
    $('shareText').value = text;
    $('shareModal').showModal();
    $('shareText').select();
  }

  const tabs = ['draw', 'book', 'about'];
  tabs.forEach((id, index) => {
    const button = $('tab-' + id);
    button.onclick = () => navigate(id);
    button.onkeydown = event => {
      const target = { ArrowRight: (index + 1) % 3, ArrowLeft: (index + 2) % 3, Home: 0, End: 2 }[event.key];
      if (target !== undefined) { event.preventDefault(); $('tab-' + tabs[target]).focus(); navigate(tabs[target]); }
    };
  });
  document.querySelectorAll('[data-draw]').forEach(button => {
    button.onclick = () => draw(Number(button.dataset.draw));
  });
  $('retryDraw').onclick = () => draw(game.getState().pending?.count || 1);
  $('share').onclick = () => share(batch[selected]);
  $('shareDetail').onclick = () => share(detail);
  $('backHome').onclick = () => {
    $('landing').hidden = false;
    $('result').hidden = true;
    $('drawStatus').textContent = '';
    $('firstDraw').focus();
    window.scrollTo(0, 0);
  };
  $('copyShare').onclick = async () => {
    const version = clearVersion;
    $('shareText').focus();
    $('shareText').select();
    try {
      if (!navigator.clipboard?.writeText) throw Error();
      await navigator.clipboard.writeText($('shareText').value);
      if (version === clearVersion) $('copyStatus').textContent = 'コピーしました。';
    } catch {
      if (version !== clearVersion) return;
      let copied = false;
      try { copied = document.execCommand?.('copy'); } catch { /* Keep the text selected. */ }
      $('copyStatus').textContent = copied ? 'コピーしました。' : '文章を選択しました。端末のコピー操作を使えます。';
    }
  };
  $('reduce').onchange = async () => { await game.setReduce($('reduce').checked); update(); };
  $('erase').onclick = () => $('eraseModal').showModal();
  function clearDisplayed() {
    clearVersion++;
    batch = []; detail = null; filter = 'all';
    for (const id of ['shareModal','detailModal','eraseModal']) if ($(id).open) $(id).close();
    $('landing').hidden = false;
    $('result').hidden = true;
    $('resultCard').replaceChildren();
    $('batchList').replaceChildren();
    $('modalContent').replaceChildren();
    $('modalNote').textContent = '';
    $('shareText').value = '';
    $('copyStatus').textContent = '';
    $('drawStatus').textContent = '';
    renderBook();
  }
  $('confirmErase').onclick = async () => {
    await game.clear();
    clearDisplayed();
    update();
  };
  window.addEventListener('storage', event => {
    if (event.storageArea && event.storageArea !== storage) return;
    if (event.key !== null && event.key !== saveKey) return;
    const before = game.getState();
    const state = game.refresh();
    if (recordsErased(event, before, state)) clearDisplayed();
    else if (tabFromHash() === 'book') renderBook();
    update();
  });
  window.addEventListener('hashchange', showTab);
  update();
  if (game.getState().pending) $('drawStatus').textContent = '読み込み途中の出会いがあります。同じ人のところから再開できます。';
  showTab();
}
