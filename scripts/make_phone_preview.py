"""Pack the real interface and the fixed 60-story pilot into one local HTML file."""
import base64
from functools import lru_cache
from html import escape
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / 'assets'
RELEASE = ROOT / 'data/v04-2025'
TARGET = ROOT / 'docs/qa/preview.html'
PILOT_CARDS = ('tone-warm', 'solo', 'signal')
OPENING = ('tone-warm-p001-e01', 'tone-warm-p003-e01', 'solo-p003-e03',
           'solo-p004-e02', 'signal-p003-e05', 'signal-p004-e04')


def data_url(mimetype, content):
    payload = base64.b64encode(content).decode('ascii')
    return f'data:{mimetype};base64,{payload}'


@lru_cache(maxsize=None)
def module_url(name):
    """Resolve relative module imports at build time; file:// never fetches a sibling."""
    script = (ASSETS / name).read_text(encoding='utf-8')

    def embed(match):
        target = module_url(match['name'])
        return f'{match["prefix"]}"{target}"'

    pattern = r'(?P<prefix>\b(?:from\s+|import\s*\(\s*|import\s+))["\']\./(?P<name>[\w-]+\.mjs)["\']'
    script = re.sub(pattern, embed, script)
    if re.search(r'\b(?:from|import)\s*\(?\s*["\']\.', script):
        raise ValueError(f'未解決のモジュール参照 {name}')
    return data_url('text/javascript;charset=utf-8', script.encode())


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def pilot_library():
    data = {name: read_json(RELEASE / name) for name in ('model.json', 'calculations.json')}
    data['about.html'] = (RELEASE / 'about.html').read_text(encoding='utf-8')
    data['sources.csv'] = (ROOT / 'docs/research/sources.csv').read_text(encoding='utf-8')
    data['./assets/legacy.json'] = read_json(ASSETS / 'legacy.json')
    # Materialize the original pilot in isolation, even after the full release grows.
    with tempfile.TemporaryDirectory() as temp:
        scratch = Path(temp)
        subprocess.run([sys.executable, '-B', str(ROOT / 'scripts/pack_stories.py'),
                        '--pilot', '--output', str(scratch / 'episodes'),
                        '--report', str(scratch / 'pack.json')], check=True, capture_output=True)
        for path in sorted((scratch / 'episodes').rglob('*.json')):
            data[path.relative_to(scratch).as_posix()] = read_json(path)
        counts = read_json(scratch / 'pack.json')
        assert counts['people'] == 12 and counts['episodes'] == 60
        assert read_json(scratch / 'edition.json') == {
            'releaseId': RELEASE.name, 'mode': 'pilot', 'cardIds': list(PILOT_CARDS)}
    # Only the reader's skin/fit is being exercised for the fourth category.
    # This sample has no editorial ID or effect on production files.
    card = 'pages'
    person = 'preview-continued'
    episode = 'preview-continued-scene'
    head = {'releaseId': RELEASE.name, 'cardId': card}
    data[f'episodes/{card}/index.json'] = {**head, 'cells': [
        {'id': 'age30', 'weight': 1, 'people': [
            {'id': person, 'part': 'part-01.json', 'episodeIds': [episode]}]}]}
    data[f'episodes/{card}/part-01.json'] = {**head, 'people': [{
        'id': person, 'age': 32, 'lifeContext': '端末試読用の表示見本',
        'episodes': [{'id': episode, 'scene': 'ふたつめの冬（分類の表示見本）',
                      'body': '付き合い始めた冬に貸した手袋を、今年も相手がはめていた。指先だけ少し違う色の糸で繕ってある。横断歩道の向こうで振られる手を見て、その人は信号が変わるまで同じように手を振った。',
                      'quote': 'そこだけ違う色だと、遠くからでもわかるね。'}]}]}
    return data


def reading_without_scripts(library):
    """Show the same first two encounters in file viewers that turn off JavaScript."""
    card_id = PILOT_CARDS[0]
    model = library['model.json']
    card = next(card for card in model['cards'] if card['id'] == card_id)
    group = next(group for group in model['groups'] if group['id'] == card['categoryId'])
    scenes = {episode['id']: (person, episode) for path, part in library.items()
              if path.startswith(f'episodes/{card_id}/part-')
              for person in part['people'] for episode in person['episodes']}
    articles = []
    for episode_id in OPENING[:2]:
        person, scene = scenes[episode_id]
        notes = person['profile']
        featured = next(note for note in notes if scene['focusTopic'] in note['topics'])
        ordered = [featured, *(note for note in notes if note is not featured)]
        passages = [f'<section class="profile-note"><h3>{escape(note["heading"])}</h3>'
                    f'<p class="profile-text">{escape(note["text"])}</p></section>' for note in ordered]
        more = ('<details class="profile-more"><summary>この人の話をもっと読む</summary>'
                + ''.join(passages[1:]) + '</details>') if len(passages) > 1 else ''
        articles.append(f"""<article class="encounter" style="--category:{escape(group['color'])}">
      <p class="category">{escape(group['label'])}</p>
      <h2>{escape(card['title'])}</h2>
      <blockquote class="quote">「{escape(scene['quote'])}」</blockquote>
      <div class="snapshot-story">
        <p class="person-line">{person['age']}歳　{escape(person['gender'])}　{escape(person['occupation'])}</p>
        <strong class="scene">{escape(scene['scene'])}</strong>
        <p class="story">{escape(scene['body'])}</p>
        {passages[0]}{more}
      </div>
    </article>""")
    return ('<noscript><section aria-labelledby="sample-heading">'
            '<h1 id="sample-heading">架空のふたりを試し読み</h1>'
            '<p>この表示では最初の2話を読めます。60話の試遊と図鑑は、'
            'このHTMLをJavaScriptが動くブラウザで開くと使えます。</p>'
            '<div class="entry-list">' + '\n'.join(articles) + '</div></section></noscript>')


PREVIEW_TOOLS = """
<section id="preview-tools" class="settings" aria-label="端末試読の設定" style="margin:1.5rem auto;max-width:46rem">
  <details id="preview-menu">
    <summary>試読用の見本を選ぶ（題を表示）</summary>
    <p>3カード・60話を固定順で試せます。継続交際には画角を確かめる見本を1話加えています。再読み込みするか、このファイルを閉じると記録は消えます。</p>
    <label for="preview-choice">読みたい場面</label>
    <select id="preview-choice" style="max-width:100%;font:inherit"></select>
    <button type="button" id="preview-draw">選んだ見本を引く</button>
  </details>
</section>"""

START = """
import { start } from APP_MODULE;
const library = JSON.parse(document.getElementById('preview-data').textContent);
const selections = new Map();
for (const id of ['tone-warm', 'solo', 'signal', 'pages']) {
  const directory = 'episodes/' + id + '/';
  const index = library[directory + 'index.json'];
  let offset = 0;
  for (const cell of index.cells) {
    cell.people.forEach((person, j) => {
      const text = library[directory + person.part].people.find(entry => entry.id === person.id);
      person.episodeIds.forEach((episodeId, k) => {
        const scene = text.episodes.find(episode => episode.id === episodeId).scene;
        selections.set(episodeId, {id, scene, age: text.age, tickets: [offset, j, k]});
      });
    });
    offset += cell.weight;
  }
}
// Start with the same common card on two different people, then compare the other voices.
const first = OPENING_STORIES;
const rotation = first.concat([...selections.keys()].sort().filter(key =>
  !first.includes(key) && !key.startsWith('preview-')));
let cursor = 0;
let selected = null;
let tickets = [];
const load = async path => {
  if (!Object.hasOwn(library, path)) throw new Error('試読ファイルに未収録の参照 ' + path);
  return library[path];
};
await start({
  loadJSON: load, loadHTML: load, storage: null, locks: null,
  storageNote: '試読の図鑑と履歴は、再読み込みするか、この画面を閉じると消えます。',
  rateLabel: '本番モデルのゲーム内排出率',
  choose(model, count) {
    const cards = [];
    tickets = [];
    for (let i = 0; i < count; i++) {
      const choice = selections.get(selected ?? rotation[cursor++ % rotation.length]);
      selected = null;
      cards.push({cardId: choice.id});
      tickets.push(...choice.tickets);
    }
    return cards;
  },
  nextIndex(length) {
    const ticket = tickets.shift();
    if (!Number.isInteger(ticket) || ticket < 0 || ticket >= length) throw new Error('試読用の抽選位置を照合できません');
    return ticket;
  }
});
// The two downloadable ledgers are repository files in the live reader.
// In the single file, expose the same bytes through local download links.
const exports = new Map([
  ['./docs/research/sources.csv', ['sources.csv', 'text/csv;charset=utf-8', () => library['sources.csv']]],
  ['./data/' + library['model.json'].releaseId + '/calculations.json',
   ['calculations.json', 'application/json', () => JSON.stringify(library['calculations.json'], null, 2)]]
]);
const blobs = new Map();
const about = document.getElementById('aboutBody');
const fixDownloads = () => {
  for (const link of about.querySelectorAll('a[href^="./"]')) {
    const key = link.getAttribute('href');
    const item = exports.get(key);
    if (!item) continue;
    if (!blobs.has(key)) blobs.set(key, URL.createObjectURL(new Blob([item[2]()], {type: item[1]})));
    link.href = blobs.get(key);
    link.download = item[0];
  }
};
new MutationObserver(fixDownloads).observe(about, {subtree: true, childList: true});
fixDownloads();
const menu = document.getElementById('preview-menu');
const picker = document.getElementById('preview-choice');
menu.addEventListener('toggle', () => {
  if (!menu.open || picker.length) return;
  const cards = library['model.json'].cards;
  for (const [key, entry] of selections) {
    const title = cards.find(card => card.id === entry.id).title;
    picker.add(new Option(title + ' ／ ' + entry.age + '歳 ／ ' + entry.scene, key));
  }
});
document.getElementById('preview-draw').addEventListener('click', () => {
  if (!selections.has(picker.value)) return;
  document.getElementById('tab-draw').click();
  const button = document.getElementById(document.getElementById('landing').hidden ? 'nextDraw' : 'firstDraw');
  if (button.disabled) return;
  selected = picker.value;
  menu.open = false;
  button.click();
});
"""


def once(text, marker, replacement):
    if text.count(marker) != 1:
        raise ValueError(f'入口HTMLの埋め込み位置を特定できません: {marker[:70]}')
    return text.replace(marker, replacement, 1)


def render():
    html = (ROOT / 'index.html').read_text(encoding='utf-8')
    library = pilot_library()
    html, _ = re.subn(r'\s*<!-- Google tag \(gtag.js\) -->\s*<script async[^>]*></script>\s*<script>[\s\S]*?</script>', '', html)
    html = once(html, '<link rel="stylesheet" href="./assets/street.css">',
                '<style>' + (ASSETS / 'street.css').read_text(encoding='utf-8') + '</style>')
    html = once(html, './assets/street.svg', data_url('image/svg+xml', (ASSETS / 'street.svg').read_bytes()))
    html = once(html, '<script src="./assets/about.js" defer></script>',
                '<script>' + (ASSETS / 'about.js').read_text(encoding='utf-8') + '</script>')
    html = once(html, '<title>すれちがい。｜他人の恋愛事情ガチャ</title>', '<title>すれちがい。｜端末試読版</title>')
    html = once(html, '</head>', '<noscript><style>.tabs, [role="tabpanel"], #editionNote, #preview-tools'
                ' { display: none !important; }</style></noscript>\n</head>')
    html = once(html, '<noscript>抽選と図鑑の表示にはJavaScriptを有効にしてください。</noscript>',
                reading_without_scripts(library))
    html = once(html, '<p id="editionNote" class="quiet" hidden></p>',
                '<p id="editionNote" class="quiet">端末試読版　60話を固定順で紹介します。排出率とレア度は本番モデルの値です。</p>')
    html = once(html, 'この端末の図鑑、履歴、以前の版の記録をすべて消去します。',
                'この試読画面の図鑑と履歴を消去します。')
    html = re.sub(r'<p>アクセス解析にGoogle Analyticsを使用します。[^<]*</p>',
                  '<p>端末試読版　60話の固定抽選</p>', html)
    html = once(html, '  </main>', PREVIEW_TOOLS + '\n  </main>')
    # Encode literal '<' so a line of dialogue can never end the enclosing script.
    data = json.dumps(library, ensure_ascii=False, separators=(',', ':')).replace('<', r'\u003c')
    bootstrap = START.replace('APP_MODULE', json.dumps(module_url('app.mjs')))
    bootstrap = bootstrap.replace('OPENING_STORIES', json.dumps(OPENING))
    html = once(html, """<script type="module">import { launch } from './assets/launch.mjs'; launch();</script>""",
                '<script type="application/json" id="preview-data">' + data +
                '</script>\n  <script type="module">' + bootstrap + '</script>')
    if 'googletagmanager.com' in html:
        raise ValueError('解析用のタグが試読ファイルに残っています')
    return html


if __name__ == '__main__':
    result = render()
    TARGET.write_text(result, encoding='utf-8')
    print(f'{TARGET.relative_to(ROOT)}: {len(result.encode()):,} bytes')
