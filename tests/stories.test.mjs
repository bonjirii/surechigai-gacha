import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chooseCards, makeStoryReader, pickWeighted } from '../assets/stories.mjs';

const release = new URL('../data/v04-2025/', import.meta.url);
const fromDisk = async path => JSON.parse(await readFile(new URL(path, release), 'utf8'));
const model = await fromDisk('model.json');

test('全カードで境界の両側を含む1,000通りを割り当てる', () => {
  const counts = new Map();
  for (let i = 0; i < model.totalWeight; i++) {
    const { id } = pickWeighted(model.cards, i);
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  for (const card of model.cards) assert.equal(counts.get(card.id), card.weight);
  for (const invalid of [-1, model.totalWeight, 1.5]) {
    assert.throws(() => pickWeighted(model.cards, invalid), RangeError);
  }
  let calls = 0;
  const batch = chooseCards(model, 10, () => { calls++; return 0; });
  assert.equal(calls, 10);
  assert.deepEqual(new Set(batch.map(x => x.cardId)), new Set([model.cards[0].id]));
});

test('10人が同じ本を開く。分冊の失敗後も同じ人と同じ話を読む', async () => {
  const requests = [];
  let fail = true;
  const get = async path => {
    requests.push(path);
    if (fail && path.includes('part-')) throw Error('404');
    return fromDisk(path);
  };
  const reader = makeStoryReader(model, get, () => 0);
  assert.equal(requests.length, 0);
  const cards = Array.from({ length: 10 }, () => ({ cardId: 'tone-warm' }));
  const choices = await reader.select(cards);
  assert.equal(requests.length, 1);
  await assert.rejects(reader.read(choices), /404/);
  assert.equal(requests.length, 2);
  fail = false;
  const people = await reader.read(choices);
  assert.equal(requests.length, 3);
  assert.equal(people.length, 10);
  for (let i = 0; i < choices.length; i++) {
    assert.equal(people[i].episodeId, choices[i].episodeId);
    assert.equal(people[i].personaId, choices[i].personaId);
    assert.ok(people[i].snapshot.quote);
  }
  assert.deepEqual(await reader.read(choices), people);
  assert.equal(requests.length, 3);
});

test('構成層と人物を固定して、その人の異なる話と発話を取得できる', async () => {
  const ticket = [0, 0, 0, 0, 0, 1];
  const reader = makeStoryReader(model, fromDisk, () => ticket.shift());
  const choices = await reader.select([{ cardId: 'solo' }, { cardId: 'solo' }]);
  const [first, second] = await reader.read(choices);
  assert.equal(first.personaId, second.personaId);
  assert.notEqual(first.episodeId, second.episodeId);
  assert.notEqual(first.snapshot.quote, second.snapshot.quote);
});

test('低速読込中の10連で同じURLを共有し、二度目は3枚とも通信せずに読む', async () => {
  const ids = ['tone-warm', 'solo', 'signal'];
  const cards = Array.from({ length: 10 }, (_, i) => ({ cardId: ids[i % ids.length] }));
  const requests = [];
  const indexGate = Promise.withResolvers(), partGate = Promise.withResolvers();
  const indexesStarted = Promise.withResolvers(), partsStarted = Promise.withResolvers();
  const reader = makeStoryReader(model, async path => {
    requests.push(path);
    if (path.endsWith('/index.json')) {
      if (requests.length === ids.length) indexesStarted.resolve();
      await indexGate.promise;
    } else {
      if (requests.length === ids.length * 2) partsStarted.resolve();
      await partGate.promise;
    }
    return fromDisk(path);
  }, () => 0);

  assert.deepEqual(requests, []);
  const selecting = reader.select(cards);
  await indexesStarted.promise;
  assert.deepEqual(requests, ids.map(id => 'episodes/' + id + '/index.json'));
  indexGate.resolve();
  const choices = await selecting;
  const reading = reader.read(choices);
  await partsStarted.promise;
  const cold = [...requests];
  assert.equal(new Set(cold).size, 6);
  partGate.resolve();
  const initial = await reading;
  assert.equal(initial.length, 10);
  assert.deepEqual(await reader.read(await reader.select(cards)), initial);
  assert.deepEqual(requests, cold);
});
