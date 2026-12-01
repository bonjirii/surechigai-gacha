"""Audit the checked-in static distribution. Use --pilot for the 60-story edition."""
import argparse
import csv
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.parse import unquote, urlsplit


ROOT = Path(__file__).resolve().parents[1]
RELEASE = ROOT / "data/v04-2025"
LEDGER = ROOT / "docs/research/sources.csv"
CHAPTERS = {"about-people", "about-sources", "about-tree", "about-ledger",
            "about-rounding", "about-alternatives", "about-end"}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def run_script(name, *options):
    command = [sys.executable, "-B", str(ROOT / "scripts" / name), *map(str, options)]
    result = subprocess.run(command, cwd=ROOT, capture_output=True, text=True)
    require(result.returncode == 0, f"{name}: {(result.stderr or result.stdout).strip()}")


def local_target(directory, reference):
    """Resolve relative URLs the way a page below a GitHub Pages project prefix would."""
    url = urlsplit(reference)
    if url.scheme in {"https", "http", "mailto", "data"}:
        return None
    path = unquote(url.path)
    require(not (url.scheme or url.netloc or path.startswith("/") or "\\" in path),
            f"配布先のサブディレクトリから参照できません: {reference}")
    if not path:
        return None
    target = (directory / path).resolve()
    require(target.is_relative_to(ROOT) and target.is_file(),
            f"{directory.relative_to(ROOT)}/ から参照できないファイル: {reference}")
    return target


class Markup(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.ids = set()
        self.sections = set()
        self.references = []
        self.modules = []
        self.in_module = False
        self.feed(path.read_text(encoding="utf-8"))
        self.close()

    def handle_starttag(self, tag, attributes):
        attrs = dict(attributes)
        ident = attrs.get("id")
        if ident:
            require(ident not in self.ids, f"HTMLのID重複: {ident}")
            self.ids.add(ident)
            if tag == "section":
                self.sections.add(ident)
        for key in ("href", "src"):
            if key in attrs:
                self.references.append(attrs[key])
        if tag == "script":
            self.in_module = attrs.get("type") == "module" and "src" not in attrs

    def handle_endtag(self, tag):
        if tag == "script":
            self.in_module = False

    def handle_data(self, data):
        if self.in_module:
            self.modules.append(data)


IMPORT = re.compile(r"""\b(?:from\s+|import\s*(?:\(\s*)?)["']([^"']+)["']""")
CSS_URL = re.compile(r"""\burl\(\s*["']?([^'"\s)]+)["']?\s*\)""")


def check_pages():
    entry = ROOT / "index.html"
    require(entry.read_bytes() == (ROOT / "koibana-gacha.html").read_bytes(),
            "index.html と koibana-gacha.html の内容が違います")
    page, about = Markup(entry), Markup(RELEASE / "about.html")
    require(not page.ids.intersection(about.ids), "入口と方法論のIDが重複しています")
    require("about" in page.ids and CHAPTERS <= about.sections, "方法論に直リンクできない章があります")
    chapters = {"#" + ident for ident in about.sections}
    require(chapters <= set(about.references), "方法論の目次から到達できない章があります")

    # The article is inserted into the page, so its hrefs resolve from the entry.
    references = page.references + about.references
    for module in page.modules:
        references.extend(IMPORT.findall(module))
    pending = []
    for ref in references:
        if ref.startswith("#"):
            require(unquote(ref[1:]) in page.ids | about.ids, f"HTMLのリンク先がありません: {ref}")
        target = local_target(ROOT, ref)
        if target:
            pending.append(target)
    visited = set()
    while pending:
        path = pending.pop()
        if path in visited:
            continue
        visited.add(path)
        pattern = {".css": CSS_URL, ".mjs": IMPORT, ".js": IMPORT}.get(path.suffix)
        if pattern:
            for ref in pattern.findall(path.read_text(encoding="utf-8")):
                target = local_target(path.parent, ref)
                if target:
                    pending.append(target)
    require(ROOT / "assets/app.mjs" in visited and ROOT / "assets/about.js" in visited,
            "入口から抽選または方法論のコードを参照できません")
    return len(visited)


def check_sources(model, calculations):
    require(local_target(RELEASE, calculations["sourceLedger"]) == LEDGER,
            "calculations.json の sourceLedger が調査正本を参照していません")
    renderer = (ROOT / "assets/about.js").read_text(encoding="utf-8")
    csv_links = re.findall(r"""\blink\([^,\n]+,\s*["']([^"']+\.csv)["']\s*\)""", renderer)
    require(LEDGER in {local_target(ROOT, url) for url in csv_links},
            "方法論画面のCSVリンクが調査正本を参照していません")
    with LEDGER.open(encoding="utf-8", newline="") as stream:
        rows = list(csv.DictReader(stream))
    inputs = calculations["inputs"]
    require(len(rows) == len(inputs) and {r["cell_id"] for r in rows} == set(inputs),
            "出典台帳と計算明細の公表セルIDが一致しません")
    for row in rows:
        item = inputs[row["cell_id"]]
        require((item["value"], item["sourceId"], item["url"], item["locator"]) ==
                (row["value"], row["source_id"], row["url"], row["table_locator"]),
                f"{row['cell_id']}: 公表値・出典・原表URL・表中の位置が台帳と不一致")
    for card in model["cards"]:
        detail = calculations["cards"][card["calcRef"]]
        require(set(detail["conditionRefs"] + detail["sourceRefs"]) <= inputs.keys(),
                f"{card['id']}: 明細に未収録の公表セル参照")
    return len(rows)


def check_corpus(model, pilot, scratch):
    from pack_stories import PILOT_CARDS

    mode = "pilot" if pilot else "release"
    cards = [c["id"] for c in model["cards"] if not pilot or c["id"] in PILOT_CARDS]
    edition = read_json(RELEASE / "edition.json")
    directory = RELEASE / "episodes"
    published = {p.parent.name for p in directory.glob("*/index.json")}
    missing = sorted(set(cards) - published)
    extra = sorted(published - set(cards))
    errors = []
    if edition["releaseId"] != model["releaseId"] or edition["mode"] != mode or edition["cardIds"] != cards:
        errors.append(f"edition.json は {edition['releaseId']} / {edition['mode']} / {len(edition['cardIds'])}枚、必要なのは {model['releaseId']} / {mode} / {len(cards)}枚")
    if missing:
        errors.append("索引がないカード " + ", ".join(missing))
    if extra:
        errors.append("対象外の索引 " + ", ".join(extra))
    require(not errors, "。".join(errors))

    # --verify checks global ID uniqueness, card/cell/person/episode membership,
    # ages, counts, and every indexed byte against the accepted editorial JSONL.
    # Verify in the other direction too: an obsolete part can survive repacking.
    report_path = scratch / "pack.json"
    options = ["--pilot"] if pilot else []
    run_script("pack_stories.py", "--verify", "--report", report_path, *options)
    report = read_json(report_path)
    require(report["releaseId"] == model["releaseId"] and report["mode"] == mode and
            set(report["cards"]) == set(cards), "パック検査記録の版または対象が不一致")
    files = {p.relative_to(directory).as_posix() for p in directory.rglob("*.json")}
    manifest = set(report["sha256"])
    require(files == manifest, "配布物と分冊目録の差分: " + ", ".join(sorted(files ^ manifest)))
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pilot", action="store_true", help="試作配布の3枚×20話と端末試読版を検収する")
    args = parser.parse_args()
    sys.dont_write_bytecode = True
    with TemporaryDirectory(prefix="surechigai-check-") as temp:
        scratch = Path(temp)
        run_script("build_model.py", "--output", scratch)
        for name in ("model.json", "calculations.json", "about.html"):
            require((scratch / name).read_bytes() == (RELEASE / name).read_bytes(),
                    f"{name}: 正本からの再生成結果と配布物がバイト不一致")
        run_script("check_model.py")
        model = read_json(RELEASE / "model.json")
        calc = read_json(RELEASE / "calculations.json")
        require(model["releaseId"] == calc["releaseId"] == RELEASE.name, "配布ディレクトリとモデルの版が不一致")
        files = check_pages()
        cells = check_sources(model, calc)
        print(f"{RELEASE.name}: 抽選表・計算明細・方法論を再生成してバイト一致。入口2件、章{len(CHAPTERS)}件、静的参照先{files}件、出典{cells}セル。", flush=True)
        report = check_corpus(model, args.pilot, scratch)
        if args.pilot:
            from make_phone_preview import TARGET, render
            require(TARGET.read_bytes() == render().encode("utf-8"),
                    "端末試読用HTMLが現在の画面・方法論・試作正本の再生成結果と違います")
        mode = "試作配布" if args.pilot else "本番配布"
        print(f"{mode}: {len(report['cards'])}枚、{report['people']}人、{report['episodes']}話。索引・分冊の全{len(report['sha256'])}ファイルを原稿と照合。")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError) as exc:
        sys.exit(f"検収失敗: {exc}")
