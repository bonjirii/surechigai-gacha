import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createGame } from '../assets/game.mjs';
import { makeStoryReader } from '../assets/stories.mjs';

const modelRoot = new URL('../data/v04-2025/', import.meta.url);
const json = async url => JSON.parse(await readFile(url, 'utf8'));
const model = await json(new URL('model.json', modelRoot));
const legacy = await json(new URL('../assets/legacy.json', import.meta.url));
const fromDisk = file => json(new URL(file, modelRoot));
const oldKey = 'surechigai-v03', currentKey = 'surechigai-v04';

class Storage {
  data = new Map();
  getItem(key) { return this.data.get(key) ?? null; }
  setItem(key, value) { this.data.set(key, String(value)); }
  removeItem(key) { this.data.delete(key); }
}

// Equivalent to granting one exclusive Web Lock at a time.
class Locks {
  previous = Promise.resolve();
  request(name, action) {
    assert.equal(name, currentKey);
    const next = this.previous.then(action);
    this.previous = next.catch(() => {});
    return next;
  }
}

const oneCard = (id = 'solo') => (_, count) => Array.from({length:count}, () => ({cardId:id}));
const create = (options = {}) => createGame({
  model, legacy, reader:makeStoryReader(model, fromDisk, () => 0), now:() => 1767139200000,
  storage:new Storage(), locks:null, choose:oneCard(), ...options,
});

test('v0.3の22枚すべてを一度だけ移行し、当時の一言と時刻を残す', async () => {
  const storage = new Storage(), counts = {}, history = [];
  Object.keys(legacy.cards).forEach((id, index) => {
    counts[id] = index + 1;
    history.unshift({id, time:10000+index});
  });
  storage.setItem(oldKey, JSON.stringify({counts, history, reduce:true}));
  const a = create({storage});
  const saved = a.getState();
  assert.deepEqual(saved.counts, {solo:counts.solo, everyday:counts.everyday, signal:counts.swipe});
  assert.equal(Object.keys(saved.legacyCounts).length, 19);
  assert.deepEqual(saved.latest, {});
  assert.equal(saved.history.length, 0);
  assert.equal(saved.legacyHistory.length, 22);
  for (const [i, e] of saved.legacyHistory.entries()) {
    assert.equal(e.releaseId, 'v03');
    assert.equal(e.personaId, null);
    assert.equal(e.episodeId, null);
    assert.equal(e.time, history[i].time);
    assert.deepEqual(e.snapshot, legacy.cards[history[i].id]);
  }
  assert.equal(legacy.cards.swipe.quote, 'あのとき何となくアプリを開いてなかったら、会ってなかったんだろうな。');
  assert.equal(legacy.cards.family.rate, 16);
  assert.equal(legacy.cards.marriage.rate, 0.1);
  assert.equal(storage.getItem(oldKey), null);
  assert.deepEqual(create({storage}).getState(), saved);
  const [first] = await a.draw(1);
  assert.equal(first.isNew, false);
  assert.equal(first.number, Object.values(counts).reduce((a,b) => a+b, 0)+1);
  assert.equal(a.getState().latest.solo.snapshot.quote, first.snapshot.quote);
  await a.clear();
  assert.equal(create({storage}).getState().reduce, true);
  assert.deepEqual(create({storage}).getState().counts, {});
  assert.deepEqual(create({storage}).getState().legacyHistory, []);
});

test('連打の10連を一括確定し、各行の写しと出会った順番を保存する', async () => {
  const storage = new Storage();
  let n = 0;
  const stream = [0,0,0, 0,0,1, 0,0,2, 0,0,3, 0,0,4];
  const reader = makeStoryReader(model, fromDisk, (size) => (stream[n++%stream.length] % size));
  const app = create({storage,reader});
  const work = app.draw(10);
  assert.equal(app.draw(1), work);
  const batch = await work;
  assert.equal(batch.length, 10);
  assert.deepEqual(batch.map(b => b.isNew), [true,...Array(9).fill(false)]);
  assert.equal(new Set(batch.map(b => b.episodeId)).size, 5);
  assert.notEqual(batch[0].snapshot.quote, batch[1].snapshot.quote);
  const reopened = create({storage}).getState();
  assert.equal(reopened.counts.solo, 10);
  assert.deepEqual(reopened.latest.solo, batch[9]);
  assert.deepEqual(reopened.history, [...batch].reverse());
  assert.equal(reopened.pending, null);
});

test('10連の一部分冊の404・再訪・別サイズのボタンでも当初の10人だけが増える', async () => {
  const storage = new Storage();
  const pick = (_, count) => Array.from({length:count}, (_, i) => ({cardId:i%2 ? 'tone-warm' : 'solo'}));
  const requests = [];
  const reader = makeStoryReader(model, async file => {
    requests.push(file);
    if (file.includes('tone-warm/part-')) throw Error('分冊404');
    return fromDisk(file);
  }, () => 0);
  const a = create({storage,reader,choose:pick});
  assert.deepEqual(requests, []);
  await assert.rejects(a.draw(10), /404/);
  assert.equal(new Set(requests).size, 4); // One index and part per card.
  const interrupted = a.getState();
  assert.deepEqual(interrupted.counts, {});
  assert.equal(interrupted.history.length, 0);
  assert.equal(interrupted.pending.choices.length, 10);
  const next = makeStoryReader(model, fromDisk, () => { throw Error('人物を引き直した'); });
  const b = create({storage,reader:next,choose:() => { throw Error('カードを引き直した'); }});
  const retry = await b.draw(1);
  assert.deepEqual(retry.map(i => i.episodeId), interrupted.pending.choices.map(i => i.episodeId));
  assert.deepEqual(retry.map(i => i.personaId), interrupted.pending.choices.map(i => i.personaId));
  assert.deepEqual(b.getState().counts, {solo:5, 'tone-warm':5});
  assert.equal(retry.filter(r => r.isNew).length, 2);
  assert.deepEqual(a.refresh(), b.getState());
});

test('索引404でもカードを維持し、次の読み込みでは同じカードから選ぶ', async () => {
  const storage = new Storage();
  const a = create({storage, reader:makeStoryReader(model, async () => {throw Error('索引404')})});
  await assert.rejects(a.draw(1), /404/);
  assert.deepEqual(a.getState().pending.cards, [{cardId:'solo'}]);
  assert.equal(a.getState().pending.choices, null);
  const next = create({storage,choose:() => {throw Error('重複選択');}});
  const [entry] = await next.draw(10);
  assert.equal(entry.cardId, 'solo');
  assert.equal(next.getState().counts.solo, 1);
});

test('同じ保存領域の二画面が同じ未確定取引を読んでも合計は一度きり', async () => {
  const storage = new Storage(), locks = new Locks();
  const gate = Promise.withResolvers(), firstReading = Promise.withResolvers();
  const disk = makeStoryReader(model, fromDisk, () => 0);
  const reader = {select:disk.select, async read(choices) {firstReading.resolve(); await gate.promise; return disk.read(choices);}};
  const a = create({storage,locks,reader});
  const first = a.draw(10);
  await firstReading.promise;
  const b = create({storage,locks,choose:() => {throw Error('別画面が引き直した');}});
  await b.setReduce(true);
  const secondBatch = await b.draw(1);
  gate.resolve();
  assert.deepEqual(await first, secondBatch);
  assert.equal(a.refresh().counts.solo, 10);
  assert.equal(a.getState().reduce, true);
  const [next] = await a.draw(1);
  assert.equal(next.number, 11);
  assert.equal(b.refresh().counts.solo, 11);
});

test('他画面や同じ画面で途中消去した取引が遅れて成功しても復活しない', async () => {
  for (const sameTab of [true,false]) {
    const storage = new Storage(), locks = new Locks();
    const entered = Promise.withResolvers(), gate = Promise.withResolvers();
    const disk = makeStoryReader(model, fromDisk, () => 0);
    const reader = {select:disk.select, async read(c) {entered.resolve();await gate.promise;return disk.read(c);}};
    const a = create({storage,locks,reader});
    const pending = a.draw(10);
    await entered.promise;
    const b = sameTab ? a : create({storage,locks});
    await b.clear();
    const restored = create({storage,locks});
    const [subsequent] = await restored.draw(1);
    gate.resolve();
    await assert.rejects(pending, {name:'AbortError'});
    assert.deepEqual(a.refresh().history, [subsequent]);
    assert.equal(a.getState().counts.solo, 1);
  }
});

test('メモリのみ、読取拒否、保存容量超過の各環境で引き続けられる', async () => {
  class ReadDenied extends Storage {getItem() {throw Error('拒否');}}
  class Quota extends Storage {setItem() {throw Error('quota');}}
  for (const storage of [null, new ReadDenied(), new Quota()]) {
    const a=create({storage});
    await a.setReduce(true);
    const [first]=await a.draw(1);
    assert.equal(a.isPersistent(), false);
    assert.equal(first.isNew, true);
    await a.draw(10);
    assert.equal(a.refresh().counts.solo, 11);
    await a.clear();
    assert.deepEqual(a.getState().counts, {});
    assert.equal(a.getState().reduce, true);
  }
});

test('履歴枠の100件は新旧合計。図鑑の最新写しは直近100件から押し出されても残る', async () => {
  const storage=new Storage();
  storage.setItem(oldKey, JSON.stringify({counts:{happy:100},history:Array.from({length:100}, (_,i) => ({id:'happy',time:200-i}))}));
  const warm=create({storage,choose:oneCard('tone-warm')});
  const [saved]=await warm.draw(1);
  assert.equal(warm.getState().legacyHistory.length, 99);
  const b=create({storage});
  for(let i=0;i<10;i++) await b.draw(10);
  const state=b.getState();
  assert.equal(state.legacyHistory.length, 0);
  assert.equal(state.history.length, 100);
  assert(state.history.every(e => e.cardId==='solo'));
  assert.deepEqual(state.latest['tone-warm'], saved);
  assert.equal(state.counts['tone-warm'], 1);
  assert.equal(state.legacyCounts.happy, 100);
});

test('版や件数が違う読込応答はコミットしない', async () => {
  const disk=makeStoryReader(model,fromDisk, () => 0);
  for (const reader of [{select:async () => [],read:disk.read}, {select:disk.select,read:async () => []}]) {
    const a=create({reader});
    await assert.rejects(a.draw(10));
    assert.deepEqual(a.getState().counts, {});
    assert.equal(a.getState().pending.count, 10);
  }
  await assert.rejects(create().draw(7), RangeError);
});

test('書込み失敗が最後の一括確定で起きてもメモリ内の履歴は10件、消去後に未完了取引が戻らない', async () => {
  const storage = new Storage();
  const save=storage.setItem.bind(storage);
  storage.setItem=(key,value) => {
    if (JSON.parse(value).history.length) throw Error('quota');
    save(key,value);
  };
  const a=create({storage});
  const batch=await a.draw(10);
  assert.equal(a.isPersistent(),false);
  assert.deepEqual(a.getState().history,[...batch].reverse());
  assert.equal(JSON.parse(storage.getItem(currentKey)).pending.count,10);
  await a.clear();
  const fresh=create({storage}).getState();
  assert.equal(fresh.pending,null);
  assert.deepEqual(fresh.counts,{});
});

test('Web Locksだけが使えないブラウザでも保存を継続する', async () => {
  const storage=new Storage(), locks={request(){throw new DOMException('拒否','SecurityError');}};
  const a=create({storage,locks});
  const [encounter]=await a.draw(1);
  assert.equal(a.isPersistent(),true);
  assert.deepEqual(create({storage}).getState().history,[encounter]);
});
