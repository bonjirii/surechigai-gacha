// A ticket denotes one integer position in the published table.
export function pickWeighted(rows, ticket) {
  if (!Number.isSafeInteger(ticket) || ticket < 0) throw new RangeError('抽選位置が範囲外です');
  for (const row of rows) {
    if (ticket < row.weight) return row;
    ticket -= row.weight;
  }
  throw new RangeError('抽選表に未割当ての位置があります');
}

export function randomIndex(size) {
  if (!Number.isSafeInteger(size) || size < 1 || size > 2 ** 32) throw new RangeError('抽選母数が範囲外です');
  if (!globalThis.crypto?.getRandomValues) return Math.floor(Math.random() * size);
  const buffer = new Uint32Array(1);
  const ceiling = 2 ** 32 - (2 ** 32 % size);
  do { globalThis.crypto.getRandomValues(buffer); } while (buffer[0] >= ceiling);
  return buffer[0] % size;
}

export function chooseCards(model, count, next = randomIndex) {
  return Array.from({ length: count }, () => ({
    cardId: pickWeighted(model.cards, next(model.totalWeight)).id
  }));
}

function checkBook(data, releaseId, cardId) {
  if (data.releaseId !== releaseId || data.cardId !== cardId) throw new Error('物語の版が一致しません');
  return data;
}

// Save the words shown at the time of the draw, including the passage paired with this scene.
function profileFor(person, episode) {
  if (!person.profile?.length) return {};
  const featured = person.profile.find(note => note.topics.includes(episode.focusTopic)) ?? person.profile[0];
  const notes = [featured, ...person.profile.filter(note => note !== featured)];
  return { gender: person.gender, occupation: person.occupation,
    profile: notes.map(({heading, text}) => ({heading, text})) };
}

export function makeStoryReader(model, getJSON, next = randomIndex) {
  const byCard = new Map(model.cards.map(card => [card.id, card]));
  const groups = new Map(model.groups.map(group => [group.id, group]));
  const cache = new Map();

  function load(cardId, filename) {
    if (!byCard.has(cardId) || !/^(index|part-[0-9]+)\.json$/.test(filename)) {
      throw new Error('物語の参照先が見つかりません');
    }
    const path = `episodes/${cardId}/${filename}`;
    if (!cache.has(path)) {
      const request = Promise.resolve().then(() => getJSON(path))
        .then(book => checkBook(book, model.releaseId, cardId))
        .catch(error => { cache.delete(path); throw error; });
      cache.set(path, request);
    }
    return cache.get(path);
  }

  async function select(cards) {
    const indexes = await Promise.all(cards.map(card => load(card.cardId, 'index.json')));
    return cards.map(({ cardId }, i) => {
      const { cells } = indexes[i];
      const total = cells.reduce((sum, cell) => sum + cell.weight, 0);
      const cell = pickWeighted(cells, next(total));
      const person = cell.people[next(cell.people.length)];
      return { cardId, cellId: cell.id, personaId: person.id, part: person.part,
        episodeId: person.episodeIds[next(person.episodeIds.length)] };
    });
  }

  async function read(choices) {
    return Promise.all(choices.map(async choice => {
      const book = await load(choice.cardId, choice.part);
      const person = book.people.find(person => person.id === choice.personaId);
      const episode = person?.episodes.find(episode => episode.id === choice.episodeId);
      if (!episode || !episode.quote || !episode.body) throw new Error('選んだ一場面を読み込めませんでした');
      const card = byCard.get(choice.cardId);
      const group = groups.get(card.categoryId);
      return {
        releaseId: model.releaseId, cardId: card.id, personaId: person.id, episodeId: episode.id,
        snapshot: { categoryId: group.id, category: group.label, color: group.color,
          title: card.title, rarity: card.rarity, rate: 100 * card.weight / model.totalWeight,
          age: person.age, lifeContext: person.lifeContext, ...profileFor(person, episode), scene: episode.scene,
          relationship: person.relationship, intention: person.intention,
          body: episode.body, quote: episode.quote }
      };
    }));
  }

  return { select, read };
}
