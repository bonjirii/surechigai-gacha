// Exercise the shipped event handlers and files without a browser. This double covers
// tree/text, attributes, simple selectors, and events. Layout and OS dialogs need phone.mjs.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { start } from '../assets/app.mjs';
import { launch } from '../assets/launch.mjs';
import { chooseCards, makeStoryReader } from '../assets/stories.mjs';
import { createGame } from '../assets/game.mjs';

const root = new URL('../', import.meta.url);
const markup = readFileSync(new URL('index.html', root), 'utf8');
const aboutScript = readFileSync(new URL('assets/about.js', root), 'utf8');
const model = JSON.parse(readFileSync(new URL('data/v04-2025/model.json', root)));
const edition = JSON.parse(readFileSync(new URL('data/v04-2025/edition.json', root)));
const legacy = JSON.parse(readFileSync(new URL('assets/legacy.json', root)));
const storeKey = 'surechigai-v04';
const publicDirectory = new URL('data/' + model.releaseId + '/', root);
const pause = () => new Promise(resolve => setImmediate(resolve));

class Events {
  handlers = new Map();
  addEventListener(type, handler) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(handler);
  }
  async emit(type, props = {}) {
    const event = { type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...props };
    if (this['on' + type]) await this['on' + type](event);
    for (const handler of this.handlers.get(type) || []) await handler(event);
    return event;
  }
}

class Element extends Events {
  constructor(tagName) {
    super();
    this.tagName = tagName;
    this.contents = [];
    this.attributes = {};
    this.dataset = {};
    this.style = { setProperty(key, value) { this[key] = value; } };
    this.classList = { toggle: (key, set) => {
      const classes = new Set((this.className || '').split(/\s+/).filter(Boolean));
      if (set) classes.add(key); else classes.delete(key);
      this.className = [...classes].join(' ');
    } };
  }
  set className(name) { this.attributes.class = String(name); }
  get className() { return this.attributes.class || ''; }
  set title(value) { this.setAttribute('title', value); }
  get title() { return this.getAttribute('title') || ''; }
  set href(value) { this.setAttribute('href', value); }
  get href() { return this.getAttribute('href') || ''; }
  set src(value) { this.setAttribute('src', value); }
  get src() { return this.getAttribute('src') || ''; }
  set tabIndex(value) { this.attributes.tabindex = String(value); }
  get tabIndex() {
    if (Object.hasOwn(this.attributes, 'tabindex')) return Number(this.attributes.tabindex);
    if (['button', 'input', 'textarea', 'select', 'summary'].includes(this.tagName) || this.tagName === 'a' && this.href) return 0;
    return -1;
  }
  setAttribute(key, value) {
    this.attributes[key] = String(value);
    if (key.startsWith('data-')) this.dataset[key.slice(5)] = String(value);
    if (key === 'hidden' || key === 'disabled') this[key] = true;
  }
  getAttribute(key) { return this.attributes[key] ?? null; }
  get children() { return this.contents.filter(n => n instanceof Element); }
  get firstElementChild() { return this.children[0] || null; }
  get textContent() { return this.contents.map(n => n instanceof Element ? n.textContent : n).join(''); }
  set textContent(value) { this.replaceChildren(String(value)); }
  append(...nodes) { this.contents.push(...nodes); }
  replaceChildren(...nodes) { this.contents = []; this.append(...nodes); }
  set innerHTML(value) { this.replaceChildren(); parse(value, this); }
  matches(selector) {
    if (selector === '*') return true;
    if (selector.startsWith('.')) return (this.className || '').split(' ').includes(selector.slice(1));
    if (selector.startsWith('#')) return this.attributes.id === selector.slice(1);
    const attr = /^\[([\w-]+)(?:="?([^"\]]+)"?)?\]$/.exec(selector);
    if (attr) return Object.hasOwn(this.attributes, attr[1]) && (attr[2] === undefined || this.attributes[attr[1]] === attr[2]);
    assert.match(selector, /^[a-z][a-z0-9]*$/, 'unsupported selector in the DOM double');
    return this.tagName === selector;
  }
  *descendants() { for (const child of this.children) { yield child; yield* child.descendants(); } }
  querySelectorAll(selector) { return [...this.descendants()].filter(el => el.matches(selector)); }
  querySelector(selector) { for (const el of this.descendants()) if (el.matches(selector)) return el; return null; }
  focus() { document.activeElement = this; }
  select() { this.selection = this.value; }
  scrollIntoView() { document.lastScrollTarget = this; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  insert(tag) { const el = new Element(tag); this.append(el); return el; }
  createTHead() { return this.insert('thead'); }
  createTBody() { return this.insert('tbody'); }
  insertRow() { return this.insert('tr'); }
  async click() {
    assert.ok(!this.disabled, 'disabled control');
    const event = await this.emit('click');
    if (!event.defaultPrevented && this.attributes.href?.startsWith('#')) location.hash = this.attributes.href;
  }
}

// Only parse the shipped, explicitly closed body/fragment markup. Native script execution
// is replaced by calling the same imported start() and the shipped rendering script below.
function parse(html, parent) {
  const stack = [parent];
  const source = html.replace(/<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  for (const token of source.match(/<[^>]+>|[^<]+/g) || []) {
    if (token.startsWith('</')) { stack.pop(); continue; }
    if (!token.startsWith('<')) { stack.at(-1).append(token); continue; }
    const [, tag, rest] = /^<([\w-]+)\b(.*)>$/s.exec(token);
    const el = new Element(tag);
    for (const [, key, dq, sq, raw] of rest.matchAll(/([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      el.setAttribute(key, dq ?? sq ?? raw ?? '');
    }
    stack.at(-1).append(el);
    if (!['br', 'img', 'input', 'hr', 'wbr'].includes(tag)) stack.push(el);
  }
  assert.equal(stack.length, 1, 'unexpected HTML structure for test parser');
}

class Storage {
  data = new Map();
  getItem(key) { return this.data.get(key) ?? null; }
  setItem(key, value) { this.data.set(key, value); }
  removeItem(key) { this.data.delete(key); }
}

async function page(t, { hash = '', storage = new Storage(), draws = [], fault = () => false,
  viaEntry = false, editionOverride, entryFile = 'index.html' } = {}) {
  const window = new Events();
  const body = new Element('body');
  const source = entryFile === 'index.html' ? markup : await readFile(new URL(entryFile, root), 'utf8');
  parse(source.match(/<body>([\s\S]*?)<\/body>/)[1], body);
  const document = {
    body, createElement: tag => new Element(tag),
    getElementById: id => body.querySelector('#' + id),
    querySelectorAll: selector => body.querySelectorAll(selector),
    querySelector: selector => body.querySelector(selector),
  };
  let currentHash = hash;
  const location = {
    get hash() { return currentHash; },
    set hash(value) {
      currentHash = value.startsWith('#') ? value : '#' + value;
      queueMicrotask(() => window.emit('hashchange'));
    },
  };
  const requests = [];
  async function fetch(path) {
    requests.push(path);
    if (fault(path)) return {ok: false};
    if (editionOverride && path.endsWith('/edition.json')) return {ok: true, json: () => editionOverride};
    const content = await readFile(new URL(path, root), 'utf8');
    return {ok: true, json: () => JSON.parse(content), text: () => content};
  }
  Object.assign(window, {localStorage: storage, scrollTo() {}});
  const navigator = {};
  for (const [name, value] of Object.entries({window, document, location, navigator, fetch})) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {value, configurable: true});
    t.after(() => { if (old) Object.defineProperty(globalThis, name, old); else delete globalThis[name]; });
  }
  Function(aboutScript)();
  const tickets = draws.map(id => {
    assert.ok(model.cards.some(c => c.id === id));
    let sum = 0;
    for (const c of model.cards) { if (c.id === id) return sum; sum += c.weight; }
  });
  let selection = 0, episodeOrdinal = 0;
  if (viaEntry) {
    assert.match(source, /import\s*\{\s*launch\s*\}\s*from\s*['"]\.\/assets\/launch\.mjs['"];\s*launch\(\)/);
    await launch();
  }
  else {
    await start({
      choose: (m, count) => chooseCards(m, count, () => {
        assert.ok(tickets.length, 'unexpected draw');
        return tickets.shift();
      }),
      nextIndex: size => ++selection % 3 === 0 ? episodeOrdinal++ % size : 0,
    });
  }
  return { $: id => document.getElementById(id), window, location, navigator, document, requests, storage,
    state: () => JSON.parse(storage.getItem(storeKey)) };
}

function unknownSlots(collection, expected) {
  const slots = collection.querySelectorAll('.unknown');
  assert.equal(slots.length, expected);
  for (const slot of slots) {
    assert.equal(slot.tagName, 'div');
    assert.equal(slot.textContent, 'まだ会っていない人');
    assert.deepEqual(slot.attributes, {class: 'unknown'});
    assert.deepEqual(slot.dataset, {});
    assert.equal(slot.ariaLabel || slot.title, '');
    assert.deepEqual(slot.children, []);
    assert.equal(slot.tabIndex, -1);
    assert.equal(slot.onclick, undefined);
    assert.equal(slot.handlers.size, 0);
    assert.equal(slot.style['--category'], undefined);
  }
}

async function sourceFor(encounter) {
  const dir = new URL('episodes/' + encounter.cardId + '/', publicDirectory);
  const index = JSON.parse(await readFile(new URL('index.json', dir)));
  const record = index.cells.flatMap(z => z.people).find(p => p.id === encounter.personaId);
  const part = JSON.parse(await readFile(new URL(record.part, dir)));
  const person = part.people.find(p => p.id === record.id);
  return {person, story: person.episodes.find(e => e.id === encounter.episodeId)};
}

async function waitFor(predicate) {
  const until = Date.now() + 3500;
  while (!predicate() && Date.now() < until) await pause();
  assert.ok(predicate(), 'expected asynchronous tab render');
}

async function confirmStory(container, encounter) {
  const {person, story} = await sourceFor(encounter);
  const card = model.cards.find(c => c.id === encounter.cardId);
  const group = model.groups.find(g => g.id === card.categoryId);
  assert.equal(container.querySelector('h2').textContent, card.title);
  assert.equal(container.querySelector('.quote').textContent, '「' + story.quote + '」');
  assert.equal(container.querySelector('.story').textContent, story.body);
  assert.equal(container.querySelector('.scene').textContent, story.scene);
  assert.equal(container.querySelector('.category').textContent, group.label);
  assert.equal(container.querySelector('.person-line').textContent, person.age + '歳　' + person.lifeContext);
  assert.deepEqual(container.querySelectorAll('dd').map(dd => dd.textContent), [person.relationship, person.intention]);
  return {card, group, story};
}

function shareText(card, group, story) {
  return [
    'すれちがい。｜架空の誰かの恋愛事情', group.label + ' ／ ' + card.title, '「' + story.quote + '」',
    card.rarity + '　ゲーム内排出率 ' + (100 * card.weight / model.totalWeight).toFixed(1) + '%',
    'https://bonjirii.github.io/surechigai-gacha/',
  ].join('\n');
}

async function externalChange(window, storage, write) {
  const oldValue = storage.getItem(storeKey);
  await write();
  const newValue = storage.getItem(storeKey);
  await window.emit('storage', {key: storeKey, storageArea: storage, oldValue, newValue});
}

test('試読の入口で旧版・本番の保存に触れず、収録順の単発と10連を実分冊から読む', async t => {
  const ids = ['tone-warm', 'solo', 'signal'];
  const editionOverride = edition.mode === 'pilot' ? undefined : {releaseId: model.releaseId, mode: 'pilot', cardIds: ids};
  const storage = new Storage();
  storage.setItem('surechigai-v03', JSON.stringify({counts: {solo: 7}, reduce: true}));
  storage.setItem(storeKey, JSON.stringify({releaseId: model.releaseId, counts: {signal: 9}}));
  const saved = new Map(storage.data);
  const reads = t.mock.method(storage, 'getItem');
  const writes = t.mock.method(storage, 'setItem');
  const removes = t.mock.method(storage, 'removeItem');
  const config = {viaEntry: true, editionOverride, storage, hash: '#book'};

  await t.test('初期0枚から11人とすれ違う', async inner => {
    const {$, requests} = await page(inner, config);
    assert.deepEqual(requests, ['./data/v04-2025/edition.json', './data/v04-2025/model.json']);
    unknownSlots($('collection'), model.cards.length);
    assert.match($('editionNote').textContent, /試読版.*3枚.*本番モデル/);
    assert.match($('storageNote').textContent, /再読み込み.*閉じる/);
    await $('tab-draw').click();
    await $('firstDraw').click();
    assert.equal($('resultCard').querySelector('h2').textContent, model.cards.find(c => c.id === ids[0]).title);
    assert.match($('resultCard').querySelector('.card-foot').textContent, /本番モデルのゲーム内排出率 36\.5%/);
    assert.equal(requests.filter(p => p.includes('/episodes/')).length, 2);
    await $('nextTen').click();
    const titles = Array.from({length: 10}, (_, n) => model.cards.find(c => c.id === ids[(n+1) % ids.length]).title);
    assert.deepEqual($('batchList').querySelectorAll('strong').map(e => e.textContent), titles);
    assert.equal($('batchList').children.filter(e => e.textContent.includes('初発見')).length, 2);
    const stories = requests.filter(p => p.includes('/episodes/'));
    assert.equal(stories.length, new Set(stories).size);
    assert.deepEqual(new Set(stories.map(p => p.split('/').at(-2))), new Set(ids));
    assert.equal(stories.filter(p => p.endsWith('/index.json')).length, 3);
    await $('share').click();
    assert.match($('shareText').value, /本番モデルのゲーム内排出率/);
    await $('tab-book').click();
    assert.equal($('tabCount').textContent, '3/' + model.cards.length);
    assert.equal($('historyList').children.length, 11);
    assert.match($('collection').querySelector('.entry-subtitle').textContent, /本番モデルのゲーム内排出率/);
    await $('tab-about').click();
    await waitFor(() => $('aboutBody').querySelector('[data-method="population"]')?.querySelector('table'));
    assert.equal($('about').hidden, false);
  });
  await t.test('同じブラウザの新しい試読は空の図鑑から始まり、消去は試読内で完結する', async inner => {
    const {$} = await page(inner, {...config, entryFile: 'koibana-gacha.html'});
    unknownSlots($('collection'), model.cards.length);
    await $('tab-draw').click();
    await $('firstTen').click();
    await $('tab-book').click();
    assert.equal($('historyList').children.length, 10);
    await $('erase').click();
    assert.match($('eraseExplanation').textContent, /この試読画面/);
    await $('confirmErase').click();
    unknownSlots($('collection'), model.cards.length);
  });
  for (const access of [reads, writes, removes]) assert.equal(access.mock.callCount(), 0);
  assert.deepEqual(storage.data, saved);
});

test('全収録の入口でモデルを1回読み、旧記録を移行し、本番1,000枠から10人を独立に引く', async t => {
  const editionOverride = edition.mode === 'release' ? undefined :
    {releaseId: model.releaseId, mode: 'release', cardIds: model.cards.map(c => c.id)};
  const storage = new Storage();
  storage.setItem('surechigai-v03', JSON.stringify({counts: {solo: 2}, reduce: true}));
  const {$, state, requests} = await page(t, {viaEntry: true, editionOverride, storage});
  assert.deepEqual(requests, ['./data/v04-2025/edition.json', './data/v04-2025/model.json', './assets/legacy.json']);
  assert.equal($('editionNote').hidden, true);
  assert.equal(storage.getItem('surechigai-v03'), null);
  assert.equal(state().counts.solo, 2);
  const ids = ['signal','signal','tone-warm','solo','solo','tone-warm','signal','solo','signal','tone-warm'];
  const total = model.cards.reduce((sum, c) => sum + c.weight, 0);
  assert.equal(total, 1000);
  const draws = ids.map(id => model.cards.slice(0, model.cards.findIndex(c => c.id === id))
    .reduce((sum, c) => sum + c.weight, 0));
  const tickets = draws.concat(Array(3 * ids.length).fill(0));
  t.mock.method(crypto, 'getRandomValues', out => {
    assert.ok(tickets.length);
    out[0] = tickets.shift();
    return out;
  });
  await $('firstTen').click();
  assert.deepEqual(tickets, []);
  assert.deepEqual(state().history.map(e => e.cardId).reverse(), ids);
  assert.equal(state().history[0].number, 12);
  assert.match($('resultCard').querySelector('.card-foot').textContent, /ゲーム内排出率 0\.8%/);
  assert.doesNotMatch($('resultCard').querySelector('.card-foot').textContent, /本番モデルの/);
});

test('初期図鑑の未知10枠に識別情報がなく、矢印でタブとフォーカスを移せる', async t => {
  const {$, document, requests} = await page(t, {hash: '#book'});
  assert.deepEqual(requests, ['./data/v04-2025/model.json']);
  unknownSlots($('collection'), model.cards.length);
  assert.equal($('tabCount').textContent, '0/10');
  assert.equal($('filters').children.length, 0);
  assert.equal($('breakdown').hidden, true);
  assert.equal($('statsLegend').children.length, 0);
  const pageText = $('book').textContent;
  assert.ok(model.cards.every(c => !pageText.includes(c.title)));
  assert.ok(model.groups.every(g => !pageText.includes(g.label)));
  const left = await $('tab-book').emit('keydown', {key: 'ArrowLeft'});
  assert.ok(left.defaultPrevented);
  assert.equal(document.activeElement, $('tab-draw'));
  assert.equal($('draw').hidden, false);
  assert.equal($('book').hidden, true);
  assert.equal($('tab-draw').getAttribute('aria-selected'), 'true');
  assert.deepEqual(['draw', 'book', 'about'].map(tab => $('tab-' + tab).tabIndex), [0, -1, -1]);
  await $('tab-draw').emit('keydown', {key: 'ArrowRight'});
  assert.equal(document.activeElement, $('tab-book'));
  assert.equal($('book').hidden, false);
});

test('単発・10連の選択行・図鑑・履歴・共有で原稿と同じ一言を保ち、確認後に消去する', async t => {
  const draws = ['tone-warm', 'signal', 'solo', 'tone-warm', 'signal', 'solo', 'tone-warm', 'signal', 'solo', 'tone-warm', 'solo'];
  const {$, document, navigator, requests, state} = await page(t, {draws});
  await $('firstDraw').click();
  const first = state().history[0];
  await confirmStory($('resultCard'), first);
  assert.equal(first.cardId, draws[0]);
  assert.equal($('result').hidden, false);
  assert.equal($('batch').hidden, true);
  assert.equal(document.activeElement, $('resultCard').querySelector('h2'));
  assert.equal($('tabCount').textContent, '1/10');
  assert.deepEqual(requests, ['./data/v04-2025/model.json', './data/v04-2025/episodes/tone-warm/index.json',
    './data/v04-2025/episodes/tone-warm/part-01.json']);
  await $('tab-book').click();
  unknownSlots($('collection'), 9);
  const group = model.groups.find(g => g.id === first.snapshot.categoryId);
  assert.deepEqual($('filters').children.map(b => b.textContent), ['すべて', group.label]);
  assert.deepEqual($('statsLegend').children.map(li => li.textContent), [group.label + '　1人　100.0%']);
  assert.ok(model.cards.filter(c => c.id !== first.cardId).every(c => !$('book').textContent.includes(c.title)));
  await $('tab-draw').click();
  await $('nextTen').click();
  const batch = state().history.slice(0, 10).reverse();
  assert.deepEqual(batch.map(enc => enc.cardId), draws.slice(1));
  assert.equal(batch.filter(enc => enc.isNew).length, 2);
  assert.equal($('tabCount').textContent, '3/10');
  assert.equal($('batchList').children.length, 10);
  const source = await Promise.all(batch.map(sourceFor));
  const quotes = source.map(x => '「' + x.story.quote + '」');
  assert.ok(new Set(quotes).size > 1);
  assert.deepEqual($('batchList').querySelectorAll('.entry-subtitle').map(n => n.textContent), quotes);
  const selected = 1;
  await $('batchList').children[selected].click();
  const item = batch[selected];
  const {card, group: selectedGroup, story} = await confirmStory($('resultCard'), item);
  assert.equal(document.activeElement, $('resultCard').querySelector('h2'));
  assert.deepEqual($('batchList').children.map(b => b.getAttribute('aria-pressed') === 'true'),
    batch.map((_, i) => i === selected));
  const expected = shareText(card, selectedGroup, story);
  const shares = [];
  navigator.share = data => { shares.push(data); };
  await $('share').click();
  assert.deepEqual(shares, [{text: expected}]);
  navigator.share = () => { throw new DOMException('cancel', 'AbortError'); };
  await $('share').click();
  assert.ok(!$('shareModal').open);
  navigator.share = () => { throw new DOMException('unavailable', 'NotAllowedError'); };
  await $('share').click();
  assert.equal($('shareModal').open, true);
  assert.equal($('shareText').value, expected);
  await $('copyShare').click();
  assert.equal($('shareText').selection, expected);
  assert.match($('copyStatus').textContent, /端末のコピー/);
  let clipboard;
  navigator.clipboard = {writeText: value => { clipboard = value; }};
  await $('copyShare').click();
  assert.equal(clipboard, expected);
  assert.equal($('copyStatus').textContent, 'コピーしました。');
  $('shareModal').close();
  await $('tab-book').click();
  unknownSlots($('collection'), 7);
  assert.equal($('historyList').children.length, 11);
  await $('historyList').children[9 - selected].click();
  assert.ok($('detailModal').open);
  await confirmStory($('modalContent'), item);
  navigator.share = data => { shares.push(data); };
  await $('shareDetail').click();
  assert.deepEqual(shares[1], {text: expected});
  $('detailModal').close();
  const entry = $('collection').querySelectorAll('button').find(b => b.querySelector('strong').textContent === card.title);
  await entry.click();
  await confirmStory($('modalContent'), state().latest[item.cardId]);
  $('detailModal').close();
  const filter = $('filters').children.find(b => b.textContent === selectedGroup.label);
  await filter.click();
  assert.equal($('collection').querySelectorAll('button').length, 1);
  assert.equal(document.activeElement.getAttribute('aria-pressed'), 'true');
  await $('erase').click();
  assert.equal($('eraseModal').open, true);
  assert.equal(state().history.length, 11);
  await $('confirmErase').click();
  assert.deepEqual(state().counts, {});
  assert.equal(state().history.length, 0);
  assert.equal($('tabCount').textContent, '0/10');
  assert.equal($('resultCard').children.length, 0);
  unknownSlots($('collection'), 10);
  assert.equal($('eraseModal').open, false);
});

test('説明の章へ直接移動でき、開示を選んだときだけ全カードの明細が現れる', async t => {
  const {$, requests, document} = await page(t, {hash: '#about-ledger'});
  const about = $('aboutBody');
  await waitFor(() => about.querySelector('[data-method="population"]')?.querySelector('table'));
  assert.equal($('about').hidden, false);
  assert.deepEqual(requests, ['./data/v04-2025/model.json', './data/v04-2025/about.html', './data/v04-2025/calculations.json']);
  assert.equal(document.lastScrollTarget, $('about-ledger'));
  const withheld = about.querySelector('[data-method="private"]');
  const disclosure = about.querySelector('[data-method="disclosure"]');
  assert.equal(withheld.children.length, 0);
  assert.equal(about.querySelectorAll('.method-select').length, 0);
  assert.ok(model.cards.every(c => !about.textContent.includes(c.title)));
  await about.querySelector('[data-disclose]').click();
  assert.equal(disclosure.open, true);
  const options = withheld.querySelectorAll('.method-select');
  assert.deepEqual(options.map(b => b.textContent), model.cards.map(c => c.title));
  const signal = model.cards.find(c => c.id === 'signal');
  await options.find(b => b.textContent === signal.title).click();
  const calculation = withheld.querySelector('.method-card');
  assert.equal(calculation.querySelector('h4').textContent, signal.title);
  assert.equal(document.activeElement, calculation.querySelector('h4'));
  assert.match(calculation.textContent, /8\/1000 = 0.8%/);
  assert.ok(calculation.querySelectorAll('a').some(link => link.href.startsWith('https://')));
  disclosure.open = false;
  await disclosure.emit('toggle');
  assert.equal(withheld.children.length, 0);
  assert.ok(model.cards.every(c => !about.textContent.includes(c.title)));
});

test('旧版に回数だけあったカードを再訪しても当時の一言を開いて共有できる', async t => {
  const storage = new Storage();
  storage.setItem('surechigai-v03', JSON.stringify({counts: {solo: 2}, history: [], reduce: true}));
  const migrated = createGame({model, legacy, storage});
  assert.deepEqual(migrated.getState().counts, {solo: 2});
  assert.equal(storage.getItem('surechigai-v03'), null);
  assert.deepEqual(migrated.getState().latest, {});
  const {$, requests, navigator} = await page(t, {storage, hash: '#book'});
  assert.ok(requests.includes('./assets/legacy.json'));
  assert.equal($('reduce').checked, true);
  unknownSlots($('collection'), 9);
  await $('collection').querySelector('button').click();
  assert.equal($('detailModal').open, true);
  assert.equal($('modalContent').querySelector('.quote').textContent, '「' + legacy.cards.solo.quote + '」');
  let outgoing;
  navigator.share = data => { outgoing = data.text; };
  await $('shareDetail').click();
  assert.ok(outgoing.includes('旧版・'));
  assert.ok(outgoing.includes(legacy.cards.solo.quote));
  assert.equal(requests.some(path => path.includes('episodes/')), false);
});

test('別タブの消去が表示中の履歴詳細・共有文・結果を片付ける', async t => {
  const {$, storage, window, navigator, document} = await page(t, {draws: ['signal']});
  await $('firstDraw').click();
  const original = $('resultCard').querySelector('.quote').textContent;
  await $('tab-book').click();
  await $('historyList').querySelector('button').click();
  await $('shareDetail').click();
  assert.ok($('detailModal').open && $('shareModal').open && $('shareText').value.includes(original));
  let rejectCopy, fallbackAttempts = 0;
  navigator.clipboard = {writeText: () => new Promise((_, reject) => { rejectCopy = reject; })};
  document.execCommand = () => { fallbackAttempts++; return false; };
  const copying = $('copyShare').click();
  await externalChange(window, storage, () => createGame({model, legacy, storage}).clear());
  rejectCopy(new DOMException('permission changed', 'NotAllowedError'));
  await copying;
  assert.equal(fallbackAttempts, 0);
  assert.equal($('copyStatus').textContent, '');
  assert.equal($('result').hidden, true);
  assert.equal($('landing').hidden, false);
  assert.equal($('resultCard').textContent, '');
  assert.equal($('modalContent').textContent, '');
  assert.equal($('shareText').value, '');
  assert.equal($('detailModal').open, false);
  assert.equal($('shareModal').open, false);
  assert.equal($('historyList').querySelectorAll('button').length, 0);
  unknownSlots($('collection'), 10);
});

test('別タブで消去すると、表示を離れた図鑑のDOMからも本文とカード名が消える', async t => {
  const {$, storage, window} = await page(t, {draws: ['signal']});
  await $('firstDraw').click();
  const quote = $('resultCard').querySelector('.quote').textContent;
  await $('tab-book').click();
  assert.ok($('historyList').textContent.includes(quote));
  await $('tab-draw').click();
  await externalChange(window, storage, () => createGame({model, legacy, storage}).clear());
  assert.equal($('book').hidden, true);
  assert.ok(!$('book').textContent.includes(quote), 'erased quote retained in an inactive tab');
  assert.equal($('collection').querySelectorAll('button').length, 0);
});

test('消去後にネイティブ共有の失敗が届いても古い一言を再表示しない', async t => {
  const {$, storage, navigator, window} = await page(t, {draws: ['solo']});
  await $('firstDraw').click();
  let rejectShare;
  navigator.share = () => new Promise((_, reject) => { rejectShare = reject; });
  const sharing = $('share').click();
  assert.equal(typeof rejectShare, 'function');
  await externalChange(window, storage, () => createGame({model, legacy, storage}).clear());
  rejectShare(new DOMException('permission changed', 'NotAllowedError'));
  await sharing;
  assert.ok(!$('shareModal').open);
  assert.equal($('shareText').value, '');
});

test('演出設定を別タブで変えても開いている共有と続行中の共有を保つ', async t => {
  const {$, storage, navigator, window} = await page(t, {draws: ['tone-warm']});
  await $('firstDraw').click();
  await $('share').click();
  const text = $('shareText').value;
  const other = createGame({model, legacy, storage});
  await externalChange(window, storage, () => other.setReduce(true));
  assert.equal($('reduce').checked, true);
  assert.equal($('shareModal').open, true);
  assert.equal($('shareText').value, text);
  $('shareModal').close();
  let rejectShare;
  navigator.share = () => new Promise((_, reject) => { rejectShare = reject; });
  const sharing = $('share').click();
  await externalChange(window, storage, () => other.setReduce(false));
  rejectShare(new DOMException('unavailable', 'NotAllowedError'));
  await sharing;
  assert.equal($('reduce').checked, false);
  assert.equal($('shareModal').open, true);
  assert.equal($('shareText').value, text);
});

test('消去後すぐ別の出会いを保存したタブから遅れて届いた消去通知も旧表示を消す', async t => {
  const {$, storage, window} = await page(t, {draws: ['tone-warm']});
  await $('firstDraw').click();
  await $('tab-book').click();
  await $('historyList').querySelector('button').click();
  await $('shareDetail').click();
  const oldValue = storage.getItem(storeKey);
  const oldQuote = $('modalContent').querySelector('.quote').textContent;
  const reader = makeStoryReader(model, async path => JSON.parse(await readFile(new URL(path, publicDirectory))), () => 0);
  const other = createGame({model, legacy, storage, reader, choose: () => [{cardId: 'signal'}]});
  await other.clear();
  const clearEvent = {key: storeKey, storageArea: storage, oldValue, newValue: storage.getItem(storeKey)};
  const [fresh] = await other.draw(1);
  await window.emit('storage', clearEvent);
  assert.equal($('tabCount').textContent, '1/10');
  assert.equal($('detailModal').open, false);
  assert.equal($('shareModal').open, false);
  assert.equal($('shareText').value, '');
  assert.ok(!$('book').textContent.includes(oldQuote));
  assert.ok($('historyList').textContent.includes(fresh.snapshot.quote));
});

test('分冊取得の失敗後、再読ボタンで選択済みの同じ話を一度だけ記録する', async t => {
  let failures = 1;
  const {$, state, requests} = await page(t, {draws: ['solo'], fault: path => {
    if (path.endsWith('/solo/part-01.json') && failures) { failures--; return true; }
    return false;
  }});
  await $('firstDraw').click();
  const pending = state().pending;
  assert.equal(state().history.length, 0);
  assert.deepEqual(state().counts, {});
  assert.equal(pending.choices.length, 1);
  assert.equal($('retryDraw').hidden, false);
  assert.match($('drawStatus').textContent, /同じ出会い/);
  await $('retryDraw').click();
  const saved = state();
  assert.deepEqual(saved.counts, {solo: 1});
  assert.equal(saved.pending, null);
  assert.equal(saved.history[0].episodeId, pending.choices[0].episodeId);
  assert.equal(requests.filter(path => path.endsWith('/solo/part-01.json')).length, 2);
  assert.equal(requests.filter(path => path.endsWith('/solo/index.json')).length, 1);
  assert.equal($('retryDraw').hidden, true);
  await confirmStory($('resultCard'), saved.history[0]);
});
