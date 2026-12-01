import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {launch} from '../assets/launch.mjs';

const model = JSON.parse(await readFile(new URL('../data/v04-2025/model.json', import.meta.url)));
const ids = model.cards.map(card => card.id);

async function boot(edition, selectedModel = model) {
  const files = [], elements = new Map();
  function getElementById(id) {
    if (!elements.has(id)) elements.set(id, {hidden: true, querySelector: getElementById});
    return elements.get(id);
  }
  let options;
  await launch({
    getJSON: async name => {
      files.push(name);
      return name === 'edition.json' ? edition : selectedModel;
    },
    run: config => { options = config; },
    doc: {getElementById},
  });
  assert.deepEqual(files, ['edition.json', 'model.json']);
  return {options, getElementById};
}

test('版・収録順・収録範囲がモデルから外れる配信情報では起動しない', async () => {
  for (const [mode, cardIds, releaseId = model.releaseId] of [
    ['release', ids.slice(1)], ['pilot', ids], ['pilot', []], ['pilot', [ids[0], ids[0]]],
    ['pilot', [ids[0], 'unpacked']], ['release', [...ids].reverse()], ['trial', ids],
    ['release', ids, 'v03'],
  ]) {
    const result = await boot({releaseId, mode, cardIds});
    assert.equal(result.options, undefined);
    assert.equal(result.getElementById('loadError').hidden, false);
    assert.equal(typeof result.getElementById('reload').onclick, 'function');
  }
});

test('収録枚数をモデルと照合し、同じモデルを画面初期化に渡す', async () => {
  const smaller = {...model, cards: model.cards.slice(0, 4)};
  const release = {releaseId: model.releaseId, mode: 'release', cardIds: ids.slice(0, 4)};
  const ready = await boot(release, smaller);
  assert.deepEqual(ready.options, {model: smaller});
  const pilot = {...release, mode: 'pilot', cardIds: [ids[0], ids[3]]};
  const sample = await boot(pilot, smaller);
  assert.equal(sample.options.model, smaller);
  assert.match(sample.getElementById('editionNote').textContent, /収録2枚/);
  assert.deepEqual(sample.options.choose(smaller, 4).map(item => item.cardId), [...pilot.cardIds, ...pilot.cardIds]);
});
