import { chooseCards } from './stories.mjs';

const STORE = 'surechigai-v04';
const PREVIOUS = 'surechigai-v03';
const LIMIT = 100;
const own = (object, key) => Object.hasOwn(object, key);
const clone = value => JSON.parse(JSON.stringify(value));
const amount = record => Object.values(record).reduce((total, value) => total + value, 0);
const timestamp = t => Number.isFinite(t) && Math.abs(t) <= 8.64e15;

function empty(releaseId, reduce = false) {
  return {releaseId, counts: {}, history: [], latest: {}, legacyCounts: {}, legacyHistory: [], reduce, pending: null};
}

function validCounts(input, knownIds) {
  const result = {};
  for (const id of knownIds) {
    const value = input?.[id];
    if (Number.isSafeInteger(value) && value > 0) result[id] = value;
  }
  return result;
}

function migrate(old, model, legacy) {
  const result = empty(model.releaseId, old?.reduce === true);
  const counts = validCounts(old?.counts, Object.keys(legacy.cards));
  for (const [oldId, count] of Object.entries(counts)) {
    if (own(model.legacyMap, oldId)) result.counts[model.legacyMap[oldId]] = count;
    else result.legacyCounts[oldId] = count;
  }
  const total = amount(counts);
  const history = Array.isArray(old?.history) ? old.history : [];
  for (const item of history) {
    if (!item || !own(legacy.cards, item.id) || !timestamp(item.time)) continue;
    result.legacyHistory.push({
      releaseId: legacy.releaseId, cardId: item.id, personaId: null, episodeId: null,
      time: item.time, number: Math.max(1, total-result.legacyHistory.length), isNew: false,
      snapshot: legacy.cards[item.id],
    });
    if (result.legacyHistory.length === LIMIT) break;
  }
  return result;
}

function validEncounter(item) {
  return item && typeof item.cardId === 'string' && timestamp(item.time) &&
    typeof item.snapshot?.title === 'string' && typeof item.snapshot?.quote === 'string' &&
    typeof item.snapshot?.body === 'string';
}

function matchesCards(choices, cards) {
  return Array.isArray(choices) && choices.length === cards.length && choices.every((item, i) =>
    item?.cardId === cards[i].cardId && typeof item.personaId === 'string' &&
    typeof item.episodeId === 'string' && typeof item.part === 'string');
}

function validateSaved(input, model, legacy, cardIds) {
  const result = empty(model.releaseId, input?.reduce === true);
  if (!input || typeof input !== 'object') return result;
  result.counts = validCounts(input.counts, cardIds);
  result.legacyCounts = validCounts(input.legacyCounts, Object.keys(legacy.cards).filter(id => !own(model.legacyMap, id)));
  if (Array.isArray(input.history)) result.history = input.history.filter(validEncounter).slice(0, LIMIT);
  if (Array.isArray(input.legacyHistory)) {
    result.legacyHistory = input.legacyHistory.filter(validEncounter).slice(0, LIMIT - result.history.length);
  }
  for (const id of cardIds) {
    const record = input.latest?.[id];
    if (result.counts[id] && validEncounter(record) && record.cardId === id) result.latest[id] = record;
  }
  const p = input.pending;
  if (input.releaseId === model.releaseId && p && typeof p.id === 'string' && [1, 10].includes(p.count) &&
      Array.isArray(p.cards) && p.cards.length === p.count && p.cards.every(c => c && cardIds.has(c.cardId))) {
    result.pending = {id: p.id, count: p.count, cards: p.cards, choices: null};
    if (matchesCards(p.choices, p.cards)) result.pending.choices = p.choices;
  }
  return result;
}

function ticketId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
}

function cancelled() {
  return new DOMException('消去済み、または別の画面で終了した抽選です。', 'AbortError');
}

export function createGame({model, reader, storage, legacy, choose = chooseCards, now = Date.now,
  locks = globalThis.navigator?.locks}) {
  const cardIds = new Set(model.cards.map(card => card.id));
  let state = empty(model.releaseId);
  let persistent = Boolean(storage);
  let needsMigration = false;
  let active = null;
  let generation = 0;

  function readStore() {
    if (!persistent) return;
    let current, previous;
    try {
      current = storage.getItem(STORE);
      previous = current === null ? storage.getItem(PREVIOUS) : null;
    } catch {
      persistent = false;
      return;
    }
    try {
      if (current !== null) {
        state = validateSaved(JSON.parse(current), model, legacy, cardIds);
        needsMigration = false;
      } else if (previous !== null) {
        state = migrate(JSON.parse(previous), model, legacy);
        needsMigration = true;
      } else {
        state = empty(model.releaseId);
        needsMigration = false;
      }
    } catch {
      // A malformed v0.4 record must not resurrect the old collection.
      state = empty(model.releaseId);
      needsMigration = false;
    }
  }

  function writeStore(next) {
    state = next;
    if (!persistent) return false;
    try { storage.setItem(STORE, JSON.stringify(next)); }
    catch {
      persistent = false;
      return false;
    }
    if (needsMigration) {
      // The original can be retired only after its full replacement has been saved.
      try { storage.removeItem(PREVIOUS); } catch { /* v0.4 takes precedence on every read */ }
      needsMigration = false;
    }
    return true;
  }

  // Network I/O happens outside this critical section. Clear, migration, settings and
  // commits always re-read under the same lock, including after another tab wins a race.
  async function exclusive(operation) {
    let entered = false;
    const run = () => { entered = true; readStore(); return operation(); };
    if (persistent && locks?.request) {
      try { return await locks.request(STORE, run); }
      catch (error) {
        if (entered || !['SecurityError', 'NotSupportedError'].includes(error?.name)) throw error;
        locks = null;
      }
    }
    return run();
  }

  readStore();
  const ready = needsMigration ? exclusive(() => { if (needsMigration) writeStore(state); }) : Promise.resolve();

  function finished(id, count) {
    const batch = state.history.filter(item => item.transactionId === id);
    if (batch.length === count) return batch.reverse();
    throw cancelled();
  }

  async function drawOnce(count, epoch) {
    await ready;
    const pending = await exclusive(() => {
      if (epoch !== generation) throw cancelled();
      if (state.pending) return state.pending;
      const pending = {id: ticketId(), count, cards: choose(model, count), choices: null};
      writeStore({...state, pending});
      return pending;
    });

    let choices = pending.choices;
    if (!choices) {
      const selected = await reader.select(pending.cards);
      if (!matchesCards(selected, pending.cards)) throw new Error('抽選した全員の場面がそろっていません。');
      choices = await exclusive(() => {
        if (epoch !== generation) throw cancelled();
        if (state.pending?.id !== pending.id) return null;
        if (state.pending.choices) return state.pending.choices;
        writeStore({...state, pending: {...state.pending, choices: selected}});
        return selected;
      });
    }
    if (!choices) return exclusive(() => finished(pending.id, pending.count));
    const stories = await reader.read(choices);
    // An incomplete/mismatched response must never be committed as a shorter batch.
    if (stories.length !== choices.length || stories.some((story, i) =>
      story.releaseId !== model.releaseId || story.cardId !== choices[i].cardId ||
      story.personaId !== choices[i].personaId || story.episodeId !== choices[i].episodeId ||
      !story.snapshot?.body || !story.snapshot?.quote)) throw new Error('抽選と取得した物語が一致しません。');

    return exclusive(() => {
      if (epoch !== generation) throw cancelled();
      if (state.pending?.id !== pending.id) return finished(pending.id, pending.count);
      const counts = {...state.counts}, latest = {...state.latest};
      const total = amount(counts) + amount(state.legacyCounts);
      const batch = stories.map((story, i) => {
        const id = story.cardId;
        const encounter = {...story, transactionId: pending.id, time: now(), number: total+i+1, isNew: !counts[id]};
        counts[id] = (counts[id] || 0) + 1;
        latest[id] = encounter;
        return encounter;
      });
      const history = [...batch].reverse().concat(state.history).slice(0, LIMIT);
      const legacyHistory = state.legacyHistory.slice(0, LIMIT-history.length);
      writeStore({...state, counts, latest, history, legacyHistory, pending: null});
      return batch;
    });
  }

  return {
    getState: () => clone(state),
    isPersistent: () => persistent,
    refresh() { readStore(); return clone(state); },
    draw(count) {
      if (![1, 10].includes(count)) return Promise.reject(new RangeError('1回または10回を選んでください。'));
      if (active) return active;
      const current = drawOnce(count, generation).finally(() => { if (active === current) active = null; });
      active = current;
      return current;
    },
    async setReduce(value) {
      await ready;
      await exclusive(() => writeStore({...state, reduce: Boolean(value)}));
    },
    async clear() {
      generation++;
      active = null;
      await ready;
      await exclusive(() => {
        // Clear legacy too, even when a preceding quota error switched to memory mode.
        try { storage?.removeItem(PREVIOUS); } catch { /* storage access may be denied */ }
        needsMigration = false;
        const saved = writeStore(empty(model.releaseId, state.reduce));
        if (!saved) {
          try { storage?.removeItem(STORE); } catch { /* in-memory state is already clear */ }
        }
      });
    },
  };
}
