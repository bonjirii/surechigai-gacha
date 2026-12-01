import { start } from './app.mjs';

const releaseId = 'v04-2025';

async function readMetadata(name) {
  const response = await fetch('./data/' + releaseId + '/' + name, {cache: 'no-cache'});
  if (!response.ok) throw Error('配信情報を読み込めません');
  return response.json();
}

function matchesModel(edition, model) {
  if (edition.releaseId !== releaseId || model.releaseId !== edition.releaseId) return false;
  const ids = edition.cardIds;
  const modelIds = model.cards.map(card => card.id);
  if (!Array.isArray(ids) || !ids.length || new Set(modelIds).size !== modelIds.length) return false;
  if (!modelIds.every(id => typeof id === 'string' && /^[a-z0-9-]+$/.test(id))) return false;
  const selected = modelIds.filter(id => ids.includes(id));
  if (selected.length !== ids.length || !selected.every((id, i) => id === ids[i])) return false;
  return edition.mode === (ids.length === modelIds.length ? 'release' : 'pilot');
}

export async function launch({getJSON = readMetadata, run = start, doc = document} = {}) {
  let edition, model;
  try {
    [edition, model] = await Promise.all([getJSON('edition.json'), getJSON('model.json')]);
    if (!matchesModel(edition, model)) throw Error('配信情報とモデルが一致しません');
  } catch {
    const error = doc.getElementById('loadError');
    error.querySelector('span').textContent = '配信情報を読み込めませんでした。';
    error.hidden = false;
    doc.getElementById('reload').onclick = () => doc.defaultView.location.reload();
    return;
  }

  if (edition.mode === 'release') return run({model});

  const note = doc.getElementById('editionNote');
  note.textContent = '試読版　収録' + edition.cardIds.length + '枚を順に紹介します。排出率とレア度は本番モデルの値です。';
  note.hidden = false;
  doc.getElementById('eraseExplanation').textContent = 'この試読画面の図鑑と履歴を消去します。';
  let next = 0;
  return run({
    model,
    storage: null,
    locks: null,
    storageNote: '試読の図鑑と履歴は、再読み込みするか、この画面を閉じると消えます。',
    rateLabel: '本番モデルのゲーム内排出率',
    choose(_model, count) {
      return Array.from({length: count}, () => ({cardId: edition.cardIds[next++ % edition.cardIds.length]}));
    }
  });
}
