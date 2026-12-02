export function el(tag, className = '', text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function categoryLine(node, color) {
  if (/^#[0-9a-f]{6}$/i.test(color)) node.style.setProperty('--category', color);
}

function profileNote({heading, text}) {
  const note = el('section', 'profile-note');
  note.append(el('h3', '', heading), el('p', 'profile-text', text));
  return note;
}

export function cardView(encounter, rateLabel) {
  const s = encounter.snapshot;
  const old = encounter.releaseId === 'v03';
  const card = el('article', 'encounter');
  categoryLine(card, s.color);
  const signature = el('div', 'card-brand');
  signature.append(el('b', '', 'すれちがい。'), el('span', '', old ? '架空の人物・旧版の記録' : '架空の人物のひと場面'));
  const heading = el('h2', '', s.title);
  heading.tabIndex = -1;
  const identity = el('div', 'identity');
  const title = el('div');
  title.append(el('p', 'category', s.category), heading);
  const street = el('img', 'street-print');
  street.alt = '';
  street.src = document.querySelector('.skyline').src;
  identity.append(title, street);
  card.append(signature, identity, el('blockquote', 'quote', '「' + s.quote + '」'));
  const scene = el('div', 'snapshot-story');
  if (s.age) {
    const bio = s.gender && s.occupation ? [s.gender, s.occupation] : [s.lifeContext];
    scene.append(el('p', 'person-line', [s.age + '歳', ...bio].filter(Boolean).join('　')));
  }
  if (s.scene) scene.append(el('strong', 'scene', s.scene));
  scene.append(el('p', 'story', s.body));
  if (Array.isArray(s.profile) && s.profile.length) {
    const [featured, ...more] = s.profile;
    scene.append(profileNote(featured));
    if (more.length) {
      const detail = el('details', 'profile-more');
      detail.append(el('summary', '', 'この人の話をもっと読む'), ...more.map(profileNote));
      scene.append(detail);
    }
  } else if (s.relationship || s.situation || s.intention) {
    const detail = el('details', 'person-detail');
    detail.append(el('summary', '', 'この人のこと'));
    const info = el('dl');
    for (const [label, value] of [['いまの関係', s.relationship || s.situation], ['本人の気持ち', s.intention]]) {
      if (value) info.append(el('dt', '', label), el('dd', '', value));
    }
    detail.append(info);
    scene.append(detail);
  }
  const foot = el('div', 'card-foot');
  foot.append(el('span', '', cardOdds(s.rarity, s.rate, rateLabel)));
  if (encounter.isNew) foot.append(el('span', 'discovery', '初めての出会い'));
  card.append(scene, foot);
  return card;
}

export function formatRate(rate) {
  return Number(rate).toLocaleString('ja-JP', {minimumFractionDigits: 1, maximumFractionDigits: 4}) + '%';
}

export function cardOdds(rarity, rate, label = 'ゲーム内排出率') {
  return rarity + '　' + label + ' ' + formatRate(rate);
}

export function entryButton(category, title, note, color, onClick, subtitle = '') {
  const button = el('button', 'entry');
  button.type = 'button';
  categoryLine(button, color);
  const description = el('span', 'entry-description');
  description.append(el('strong', '', title));
  if (subtitle) description.append(el('small', 'entry-subtitle', subtitle));
  button.append(el('span', 'class-label', category), description, el('small', '', note));
  button.addEventListener('click', onClick);
  return button;
}

export function messageFor(encounter, rateLabel) {
  const s = encounter.snapshot;
  return [
    'すれちがい。｜架空の誰かの恋愛事情',
    s.category + ' ／ ' + s.title,
    '「' + s.quote + '」',
    (encounter.releaseId === 'v03' ? '旧版・' : '') + cardOdds(s.rarity, s.rate, rateLabel),
    'https://bonjirii.github.io/surechigai-gacha/'
  ].join('\n');
}
