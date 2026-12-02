// Browser acceptance for the project subpath. Requires Playwright and its selected browser.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const release = path.join(root, 'data/v04-2025');
const previewOnly = process.argv.includes('--preview-only');
const images = await mkdtemp(path.join(tmpdir(), 'surechigai-phone-'));
const basePath = '/surechigai-gacha/';
const site = 'https://bonjirii.github.io/surechigai-gacha/';
const readJSON = async filename => JSON.parse(await readFile(filename, 'utf8'));
const model = await readJSON(path.join(release, 'model.json'));
const edition = await readJSON(path.join(release, 'edition.json'));
if (process.argv.includes('--pilot')) assert.equal(edition.mode, 'pilot', '--pilot は収録3枚の配信を検査します');
const require = createRequire(import.meta.url);
const browserName = process.env.PW_BROWSER || 'chromium';
const { [browserName]: engine } = require(process.env.PW_PACKAGE || 'playwright');

async function openBrowser() {
  const executablePath = process.env.PW_CHROME;
  const args = [];
  if (executablePath === '/opt/meta-chromium/chrome') {
    const policy = '/var/lib/hatch-browser/rootfs-base/usr/share/hatch/chromium/webgl-allowed-domains.txt';
    const digest = createHash('sha256').update(await readFile(policy)).digest('hex');
    args.push('--disable-crashpad-for-testing', '--hatch-webgl-allowed-domains-file=' + policy,
      '--hatch-webgl-allowed-domains-sha256=' + digest);
  }
  return engine.launch({ headless: true, executablePath, args });
}

async function serve() {
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
    '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
  const server = createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      if (!pathname.startsWith(basePath)) throw Error();
      const relative = decodeURIComponent(pathname.slice(basePath.length)) || 'index.html';
      const file = path.resolve(root, relative);
      if (!file.startsWith(path.resolve(root) + path.sep) || !(await stat(file)).isFile()) throw Error();
      res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
      res.end(await readFile(file));
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return { server, url: 'http://127.0.0.1:' + server.address().port + basePath };
}

// Derive deterministic tickets from the shipped indexes. Read the expected dialogue
// from the shipped part, independently of the application's history and rendering.
async function example(cardId, whichPerson = 0, whichStory = 0) {
  const cardNo = model.cards.findIndex(c => c.id === cardId);
  assert.ok(cardNo >= 0);
  const cardTicket = model.cards.slice(0, cardNo).reduce((n, c) => n + c.weight, 0);
  const folder = path.join(release, 'episodes', cardId);
  const { cells } = await readJSON(path.join(folder, 'index.json'));
  let offset = 0;
  const people = [];
  for (const cell of cells) {
    cell.people.forEach((p, index) => people.push({ p, index, offset }));
    offset += cell.weight;
  }
  const { p, index, offset: ageTicket } = people[whichPerson % people.length];
  const j = whichStory % p.episodeIds.length;
  const { people: entries } = await readJSON(path.join(folder, p.part));
  const entry = entries.find(person => person.id === p.id);
  const episode = entry.episodes.find(e => e.id === p.episodeIds[j]);
  return { cardId, cardTicket, ages: [ageTicket, index, j], person: entry, episode, card: model.cards[cardNo] };
}

async function contextFor(browser, width = 360) {
  const context = await browser.newContext({ viewport: { width, height: 640 }, screen: { width, height: 640 },
    deviceScaleFactor: 1, hasTouch: true, locale: 'ja-JP', reducedMotion: 'reduce' });
  // Avoid sending verification visits to the production analytics property.
  await context.route(/^https?:\/\/[^/]*(?:googletagmanager\.com|google-analytics\.com)\//, r => r.abort());
  await context.addInitScript(() => {
    window.phoneTickets = [];
    window.phoneShares = [];
    window.phoneMode = 'copy';
    const nativeRandom = crypto.getRandomValues.bind(crypto);
    Object.defineProperty(crypto, 'getRandomValues', { configurable: true, value(array) {
      if (array instanceof Uint32Array && array.length === 1 && window.phoneTickets.length) {
        array[0] = window.phoneTickets.shift();
        return array;
      }
      return nativeRandom(array);
    } });
    Object.defineProperty(navigator, 'share', { configurable: true, get() {
      if (window.phoneMode === 'copy') return undefined;
      return async ({ text }) => {
        window.phoneShares.push(text);
        if (window.phoneMode === 'cancel') throw new DOMException('中止', 'AbortError');
      };
    } });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async text => { window.phoneCopied = text; }
    } });
  });
  return context;
}

async function releaseContext(browser) {
  const context = await contextFor(browser);
  if (edition.mode === 'pilot') {
    // Exercise the unmodified weighted draw and migration at M3. Only the metadata
    // response is a fixture. Every index and story chosen below is an actual file.
    await context.route('**/data/' + model.releaseId + '/edition.json', route => route.fulfill({
      json: {releaseId: model.releaseId, mode: 'release', cardIds: model.cards.map(card => card.id)}
    }));
  }
  return context;
}

async function tickets(page, examples) {
  await page.evaluate(input => { window.phoneTickets = input; }, [
    ...examples.map(v => v.cardTicket), ...examples.flatMap(v => v.ages)
  ]);
}

async function draw(page, button, examples, total) {
  await tickets(page, examples);
  await page.locator(button).click();
  await page.waitForFunction(expected =>
    JSON.parse(localStorage.getItem('surechigai-v04') || '{}').history?.[0]?.number === expected, total);
  assert.deepEqual(await page.evaluate(() => window.phoneTickets), []);
}

async function screenshot(page, name) {
  await page.screenshot({ path: path.join(images, name + '.png'), animations: 'disabled' });
}

async function frame(page, name) {
  await page.evaluate(() => window.scrollTo(0, 0));
  const bounds = await page.locator('#resultCard .card-brand, #resultCard .category, #resultCard h2, #resultCard .quote')
    .evaluateAll(nodes => nodes.map(node => {
      const rect = node.getBoundingClientRect();
      return { text: node.textContent, visible: rect.width > 0 && rect.height > 0 && rect.left >= 0 &&
        rect.right <= innerWidth + 0.5 && rect.top >= 0 && rect.bottom <= innerHeight + 0.5 };
    }));
  assert.equal(bounds.length, 4);
  assert.ok(bounds.every(b => b.visible), JSON.stringify(bounds));
  assert.match(bounds[0].text, /すれちがい。.*架空の人物/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await screenshot(page, name);
  const grayscale = await page.addStyleTag({ content: 'html {filter: grayscale(1) !important}' });
  await screenshot(page, name + '-mono');
  await grayscale.evaluate(style => style.remove());
}

async function assertResult(page, expected, area = '#resultCard') {
  assert.equal(await page.locator(area + ' h2').textContent(), expected.card.title);
  assert.equal(await page.locator(area + ' .category').textContent(), model.groups.find(g => g.id === expected.card.categoryId).label);
  assert.equal(await page.locator(area + ' .quote').textContent(), '「' + expected.episode.quote + '」');
  assert.equal(await page.locator(area + ' .story').textContent(), expected.episode.body);
  if (expected.person.profile) {
    const {age, gender, occupation, profile} = expected.person;
    assert.equal(await page.locator(area + ' .person-line').textContent(), [age + '歳', gender, occupation].join('　'));
    const note = profile.find(n => n.topics.includes(expected.episode.focusTopic));
    assert.equal(await page.locator(area + ' .profile-text').first().textContent(), note.text);
  }
}

async function readAbout(page) {
  await page.locator('#about-end').waitFor();
  const disclosure = page.locator('#about-ledger details');
  assert.equal(await disclosure.evaluate(d => d.open), false);
  const text = await page.locator('#aboutBody').textContent();
  for (const c of model.cards) assert.ok(!text.includes(c.title), '開示前の題 ' + c.title);
  assert.match(text.trim(), /掲載している数値はあくまでも妄想によるジョークです。$/);
  await page.locator('[data-disclose]').click();
  await page.waitForFunction(() => document.querySelector('#about-ledger details').open);
  for (const c of model.cards) assert.ok((await disclosure.textContent()).includes(c.title));
  await disclosure.locator('summary').click();
  await page.waitForFunction(() => !document.querySelector('#about-ledger details .method-card'));
}

async function visitPilot(browser, url, entry, saved) {
  const context = await contextFor(browser);
  try {
    const keys = ['surechigai-v03', 'surechigai-v04'];
    await context.addInitScript(({keys, values}) => {
      if (sessionStorage.getItem('seeded')) return;
      keys.forEach((key, i) => { if (values[i] !== null) localStorage.setItem(key, values[i]); });
      sessionStorage.setItem('seeded', '1');
    }, {keys, values: saved});
    const page = await context.newPage();
    const errors = [], files = [];
    page.on('pageerror', error => errors.push(String(error)));
    page.on('request', request => {
      const file = new URL(request.url()).pathname.split(basePath).pop();
      if (file.startsWith('data/') || file === 'assets/legacy.json') files.push(file);
    });
    await page.goto(new URL(entry + '#book', url).href);
    await page.locator('#collection .unknown').first().waitFor();
    const prefix = 'data/' + model.releaseId + '/';
    assert.deepEqual([...files].sort(), [prefix + 'edition.json', prefix + 'model.json']);
    assert.match(await page.locator('#editionNote').textContent(), /試読版.*3枚.*本番モデル/);
    assert.match(await page.locator('#storageNote').textContent(), /再読み込み.*閉じる/);
    assert.equal(await page.locator('#collection .unknown').count(), model.cards.length);
    await page.locator('#tab-draw').click();
    const ids = edition.cardIds;
    assert.deepEqual(ids, ['tone-warm', 'solo', 'signal']);
    const first = await example(ids[0]);
    // The fixed pilot spends no integer ticket on the card itself.
    const selectPeople = async sample => page.evaluate(
      values => { window.phoneTickets = values; }, sample.flatMap(x => x.ages));
    await selectPeople([first]);
    await page.locator('#firstDraw').click();
    await page.locator('#resultCard .quote').waitFor();
    await assertResult(page, first);
    assert.match(await page.locator('#resultCard .card-foot').textContent(), /本番モデルのゲーム内排出率 36\.5%/);
    assert.equal(files.filter(f => f.includes('/episodes/')).length, 2);
    await frame(page, 'pilot-' + entry.replace('.html', '') + '-360');

    const batch = await Promise.all(Array.from({length: 10}, (_, i) => example(ids[(i+1) % ids.length], i, 2*i)));
    await selectPeople(batch);
    await page.locator('#nextTen').click();
    const rows = page.locator('#batchList').getByRole('button');
    await rows.nth(9).waitFor();
    assert.equal(await rows.count(), 10);
    assert.equal(await rows.filter({hasText: '初発見'}).count(), 2);
    for (const [i, person] of batch.entries()) {
      const text = await rows.nth(i).textContent();
      assert.ok(text.includes(person.card.title) && text.includes(person.episode.quote));
    }
    assert.deepEqual(await page.evaluate(() => window.phoneTickets), []);
    const storyPaths = files.filter(f => f.includes('/episodes/'));
    assert.equal(new Set(storyPaths).size, storyPaths.length);
    assert.deepEqual(new Set(storyPaths.map(f => f.split('/').at(-2))), new Set(ids));
    await rows.nth(1).click();
    await assertResult(page, batch[1]);
    await page.locator('#share').click();
    const share = await page.locator('#shareText').inputValue();
    assert.ok(share.includes(batch[1].episode.quote));
    assert.match(share, /本番モデルのゲーム内排出率 0\.8%/);
    await page.locator('#shareModal form button').click();
    await page.locator('#tab-book').click();
    await page.locator('#historyList button').nth(10).waitFor();
    assert.equal(await page.locator('#historyList button').count(), 11);
    assert.match(await page.locator('#collection .entry-subtitle').first().textContent(), /本番モデル/);
    const savedNow = () => page.evaluate(names => names.map(name => localStorage.getItem(name)), keys);
    assert.deepEqual(await savedNow(), saved);

    await page.reload();
    await page.locator('#collection .unknown').first().waitFor();
    assert.equal(await page.locator('#collection .unknown').count(), model.cards.length);
    assert.equal(await page.locator('#historyList button').count(), 0);
    await page.locator('#tab-draw').click();
    await selectPeople([first]);
    await page.locator('#firstDraw').click();
    await page.locator('#resultCard h2').waitFor();
    await assertResult(page, first);
    await page.locator('#tab-book').click();
    await page.locator('#erase').click();
    assert.match(await page.locator('#eraseExplanation').textContent(), /試読画面/);
    await page.locator('#confirmErase').click();
    await page.waitForFunction(() => document.querySelector('#progress').value === 0);
    assert.deepEqual(await savedNow(), saved);
    await page.locator('#tab-about').click();
    await readAbout(page);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

async function visitRelease(browser, url) {
  const context = await releaseContext(browser);
  try {
    const page = await context.newPage();
    const errors = [], requests = [];
    page.on('pageerror', e => errors.push(String(e)));
    page.on('request', req => { if (req.url().includes('/episodes/')) requests.push(new URL(req.url()).pathname); });
    await page.goto(url);
    await page.locator('#firstDraw:enabled').waitFor();
    assert.equal(requests.length, 0, '入口で本文を取得');
    await screenshot(page, 'entrance-360');
    await page.locator('#tab-book').click();
    await page.locator('#book:visible').waitFor();
    const unknown = await page.locator('#collection > *').evaluateAll(nodes => nodes.map(n =>
      [n.outerHTML, n.textContent, n.tabIndex]));
    assert.equal(unknown.length, model.cards.length);
    assert.equal(new Set(unknown.map(v => v[0])).size, 1);
    assert.ok(unknown.every(v => v[1] === 'まだ会っていない人' && v[2] === -1));
    assert.equal(await page.locator('#collection button, #filters button').count(), 0);
    assert.ok(!await page.locator('#breakdown').isVisible());
    const collection = page.locator('#collection');
    if (collection.ariaSnapshot) {
      const tree = await collection.ariaSnapshot();
      for (const card of model.cards) assert.ok(!tree.includes(card.title), '音声用の題 ' + card.title);
      for (const group of model.groups) assert.ok(!tree.includes(group.label), '音声用の分類 ' + group.label);
    }
    await screenshot(page, 'book-empty');
    await page.locator('#tab-book').focus();
    await page.keyboard.press('ArrowLeft');
    await page.locator('#firstDraw:visible').waitFor();
    const a = await example('tone-warm');
    const b = await example('tone-warm', 1, 1);
    await draw(page, '#firstDraw', [a], 1);
    await assertResult(page, a);
    assert.equal(requests.length, 2, '最初の単発は索引と分冊を各1回');
    await frame(page, 'ordinary-360');
    await page.locator('#tab-book').click();
    await page.locator('#book:visible').waitFor();
    assert.equal(await page.locator('#collection .unknown').count(), model.cards.length - 1);
    assert.equal(await page.locator('#filters button').count(), 2);
    await screenshot(page, 'book-one');
    await page.locator('#tab-draw').click();
    await draw(page, '#nextDraw', [b], 2);
    await assertResult(page, b);
    assert.notEqual(a.episode.quote, b.episode.quote);
    assert.equal(await page.locator('#resultCard .discovery').count(), 0);

    const batch = await Promise.all(Array.from({ length: 10 }, (_, i) => example(
      ['signal', 'solo', 'signal', 'tone-warm'][i % 4], i, 3 * i)));
    await draw(page, '#nextTen', batch, 12);
    const batchRows = page.locator('#batchList').getByRole('button');
    assert.equal(await batchRows.count(), 10);
    assert.equal(await batchRows.filter({hasText: '初発見'}).count(), 2);
    assert.equal(requests.length, new Set(requests).size, '同じURLを複数取得');
    for (const [index, item] of batch.entries()) {
      const row = batchRows.nth(index);
      assert.ok((await row.textContent()).includes(item.episode.quote));
      await row.click();
      await assertResult(page, item);
      assert.equal(await row.getAttribute('aria-pressed'), 'true');
    }
    const chosen = batch[2];
    await page.locator('#batchList button.entry').nth(2).click();
    await frame(page, 'rare-360');
    await page.setViewportSize({ width: 320, height: 640 });
    await frame(page, 'rare-320');
    await page.setViewportSize({ width: 360, height: 640 });
    await page.locator('#share').click();
    let contents = await page.locator('#shareText').inputValue();
    assert.ok(contents.includes(chosen.episode.quote) && contents.includes(chosen.card.title));
    assert.ok(contents.includes('架空') && contents.includes('ゲーム内排出率') && contents.includes(site));
    await page.locator('#copyShare').click();
    assert.equal(await page.evaluate(() => window.phoneCopied), contents);
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      document.execCommand = () => false;
    });
    await page.locator('#copyShare').click();
    assert.match(await page.locator('#copyStatus').textContent(), /選択/);
    assert.ok(await page.locator('#shareText').evaluate(area =>
      area.selectionStart === 0 && area.selectionEnd === area.value.length));
    await page.locator('#shareModal form button').click();

    await page.evaluate(() => { window.phoneMode = 'cancel'; });
    await page.locator('#share').click();
    assert.ok(!await page.locator('#shareModal').isVisible());
    assert.equal(await page.evaluate(() => window.phoneShares.at(-1)), contents);
    await assertResult(page, chosen);
    await page.locator('#tab-book').click();
    await page.locator('#book:visible').waitFor();
    assert.match(await page.locator('#bookTotal').textContent(), /12/);
    // The ten encounters were prepended to history in reverse draw order.
    const inHistory = page.locator('#historyList').getByRole('button').nth(7);
    assert.ok((await inHistory.textContent()).includes(chosen.episode.quote));
    await inHistory.click();
    await assertResult(page, chosen, '#modalContent');
    await page.evaluate(() => { window.phoneMode = 'share'; });
    await page.locator('#shareDetail').click();
    assert.equal(await page.evaluate(() => window.phoneShares.at(-1)), contents);
    await page.keyboard.press('Escape');
    assert.ok(!await page.locator('#detailModal').isVisible());

    await page.locator('#tab-draw').click();
    const single = batch[1];
    await page.locator('#batchList button.entry').nth(1).click();
    await assertResult(page, single);
    await frame(page, 'single-360');
    if (edition.mode === 'release') {
      const continued = await example('pages');
      await draw(page, '#nextDraw', [continued], 13);
      await assertResult(page, continued);
      await frame(page, 'continued-360');
    }
    for (const entrance of ['index.html#about', 'koibana-gacha.html#about-ledger']) {
      const response = await page.goto(new URL(entrance, url).href);
      assert.equal(response.status(), 200);
      await readAbout(page);
    }
    await page.locator('#tab-book').click();
    await page.locator('#erase').click();
    await page.locator('#confirmErase').click();
    await page.reload();
    await page.locator('#book:visible').waitFor();
    assert.equal(await page.locator('#collection .unknown').count(), model.cards.length);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function retryMissingPart(browser, url) {
  const context = await releaseContext(browser);
  try {
    const page = await context.newPage();
    const expected = await example('signal');
    await page.route('**/episodes/signal/part-*.json', r => r.fulfill({ status: 404, body: '' }), { times: 1 });
    await page.goto(url);
    await page.locator('#firstDraw:enabled').waitFor();
    await tickets(page, [expected]);
    await page.evaluate(() => { const b = document.querySelector('#firstDraw'); b.click(); b.click(); });
    await page.locator('#retryDraw:visible').waitFor();
    const pending = await page.evaluate(() => JSON.parse(localStorage.getItem('surechigai-v04')));
    assert.deepEqual(pending.counts, {});
    assert.equal(pending.pending.choices[0].episodeId, expected.episode.id);
    await page.reload();
    await page.locator('#retryDraw').click();
    await page.locator('#resultCard h2').waitFor();
    await assertResult(page, expected);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('surechigai-v04')).history.length), 1);
  } finally {
    await context.close();
  }
}

async function visitOffline(browser) {
  const context = await contextFor(browser);
  try {
    const page = await context.newPage();
    const external = [];
    page.on('request', r => { if (/^https?:/.test(r.url())) external.push(r.url()); });
    await page.goto(pathToFileURL(path.join(root, 'docs/qa/preview.html')).href);
    await page.locator('#firstDraw:enabled').waitFor();
    await page.locator('#tab-book').click();
    await page.locator('#book:visible').waitFor();
    assert.equal(await page.locator('#collection .unknown').count(), model.cards.length);
    await page.locator('#tab-draw').click();
    await page.locator('#firstDraw').click();
    await page.locator('#resultCard .quote').waitFor();
    assert.match(await page.locator('#resultCard .quote').textContent(), /カラメルまで半分/);
    const continuation = page.locator('#resultCard .profile-more');
    assert.ok(!await continuation.locator('.profile-text').first().isVisible());
    await continuation.locator('summary').click();
    assert.ok(await continuation.locator('.profile-text').first().isVisible());
    const firstPerson = await page.locator('#resultCard .person-line').textContent();
    const firstTitle = await page.locator('#resultCard h2').textContent();
    await page.locator('#nextDraw').click();
    await page.waitForFunction(() => document.querySelector('#resultCard .quote')?.textContent.includes('端っこ二枚'));
    assert.equal(await page.locator('#resultCard h2').textContent(), firstTitle);
    assert.notEqual(await page.locator('#resultCard .person-line').textContent(), firstPerson);
    await page.locator('#tab-book').click();
    await page.locator('#book:visible').waitFor();
    assert.equal(await page.locator('#collection button.entry').count(), 1);
    assert.equal(await page.locator('#historyList button.entry').count(), 2);
    await page.locator('#preview-menu summary').click();
    await page.locator('#preview-choice option').last().waitFor({ state: 'attached' });
    assert.equal(await page.locator('#preview-choice option').count(), 61);
    await page.locator('#preview-choice').selectOption('preview-continued-scene');
    await page.locator('#preview-draw').click();
    await page.waitForFunction(() => document.querySelector('#resultCard .category').textContent === '継続交際');
    await frame(page, 'preview-continued-360');
    assert.deepEqual(external, [], 'ローカル読書に外部通信が発生');
  } finally {
    await context.close();
  }
}

async function readWithoutScripts(browser) {
  const page = await browser.newPage({javaScriptEnabled: false, viewport: {width: 360, height: 640}});
  try {
    await page.goto(pathToFileURL(path.join(root, 'docs/qa/preview.html')).href);
    const cards = page.locator('section[aria-labelledby="sample-heading"] article');
    assert.equal(await cards.count(), 2);
    const opening = ['tone-warm-p001-e01', 'tone-warm-p003-e01'];
    const original = await readFile(path.join(root, 'editorial/pilot/episodes/tone-warm.jsonl'), 'utf8');
    const lines = original.trim().split('\n').map(line => JSON.parse(line));
    const authors = await readFile(path.join(root, 'editorial/pilot/personas/tone-warm.jsonl'), 'utf8');
    const people = authors.trim().split('\n').map(line => JSON.parse(line));
    for (const [i, id] of opening.entries()) {
      const episode = lines.find(row => row.episodeId === id);
      const person = people.find(row => row.personaId === episode.personaId);
      const featured = person.profile.find(note => note.topics.includes(episode.focusTopic));
      assert.equal(await cards.nth(i).locator('.quote').textContent(), '「' + episode.quote + '」');
      assert.equal(await cards.nth(i).locator('.story').textContent(), episode.body);
      assert.equal(await cards.nth(i).locator('.person-line').textContent(),
        [person.age + '歳', person.gender, person.occupation].join('　'));
      assert.deepEqual(await cards.nth(i).locator('.profile-text').allTextContents(),
        [featured, ...person.profile.filter(note => note !== featured)].map(note => note.text));
      assert.ok(await cards.nth(i).isVisible());
    }
    assert.ok(!await page.locator('#firstDraw').isVisible());
  } finally { await page.close(); }
}

async function revisitMigratedCard(browser, url) {
  const context = await releaseContext(browser);
  try {
    const page = await context.newPage();
    await context.addInitScript(() => {
      if (sessionStorage.getItem('phone-fixture')) return;
      sessionStorage.setItem('phone-fixture', '1');
      localStorage.setItem('surechigai-v03', JSON.stringify({ counts: { solo: 2 }, history: [], reduce: true }));
    });
    await page.goto(new URL('koibana-gacha.html#book', url).href);
    await page.locator('#collection button.entry').first().waitFor();
    await page.reload();
    await page.locator('#collection button.entry').first().click();
    const legacy = await readJSON(path.join(root, 'assets/legacy.json'));
    assert.equal(await page.locator('#modalContent .quote').textContent(), '「' + legacy.cards.solo.quote + '」');
    assert.ok(await page.locator('#reduce').isChecked());
    assert.equal(await page.evaluate(() => localStorage.getItem('surechigai-v03')), null);
  } finally { await context.close(); }
}

let browser, host;
try {
  browser = await openBrowser();
  if (!previewOnly) {
    host = await serve();
    if (edition.mode === 'pilot') {
      const previous = JSON.stringify({counts: {solo: 7}, history: [], reduce: true});
      await visitPilot(browser, host.url, 'index.html', [previous, null]);
      await visitPilot(browser, host.url, 'koibana-gacha.html', [
        previous, JSON.stringify({releaseId: model.releaseId, counts: {signal: 9}})
      ]);
      console.log('試読版の両入口を検証。本番モデル・旧版移行は配信情報だけを切り替えて検証します。');
    }
    await visitRelease(browser, host.url);
    await retryMissingPart(browser, host.url);
    await revisitMigratedCard(browser, host.url);
  }
  await visitOffline(browser);
  await readWithoutScripts(browser);
  console.log('Playwright acceptance passed. Screenshots:', images);
} finally {
  if (host) await new Promise(resolve => host.server.close(resolve));
  await browser?.close();
}
