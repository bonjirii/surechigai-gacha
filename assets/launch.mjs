import { start } from './app.mjs';

const releaseId = 'v04-2025';

async function readEdition() {
  const response = await fetch('./data/' + releaseId + '/edition.json', {cache: 'no-cache'});
  if (!response.ok) throw Error('配信情報を読み込めません');
  return response.json();
}

export async function launch({getEdition = readEdition, run = start, doc = document} = {}) {
  let edition;
  try {
    edition = await getEdition();
    const ids = edition.cardIds;
    const expectedCount = {pilot: 3, release: 10}[edition.mode];
    if (edition.releaseId !== releaseId || !Array.isArray(ids) || ids.length !== expectedCount ||
        new Set(ids).size !== ids.length || !ids.every(id => typeof id === 'string' && /^[a-z-]+$/.test(id))) {
      throw Error('配信情報と版が一致しません');
    }
  } catch {
    const error = doc.getElementById('loadError');
    error.querySelector('span').textContent = '配信情報を読み込めませんでした。';
    error.hidden = false;
    doc.getElementById('reload').onclick = () => doc.defaultView.location.reload();
    return;
  }

  if (edition.mode === 'release') return run();

  const note = doc.getElementById('editionNote');
  note.textContent = '試読版　収録3枚を順に紹介します。排出率とレア度は本番モデルの値です。';
  note.hidden = false;
  doc.getElementById('eraseExplanation').textContent = 'この試読画面の図鑑と履歴を消去します。';
  let next = 0;
  return run({
    storage: null,
    locks: null,
    storageNote: '試読の図鑑と履歴は、再読み込みするか、この画面を閉じると消えます。',
    rateLabel: '本番モデルのゲーム内排出率',
    choose(_model, count) {
      return Array.from({length: count}, () => ({cardId: edition.cardIds[next++ % edition.cardIds.length]}));
    }
  });
}
