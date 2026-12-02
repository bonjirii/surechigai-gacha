"""Validate the editorial JSONL, choose a reproducible reading sample and pack static JSON."""
import argparse
from collections import defaultdict
from contextlib import contextmanager
from fractions import Fraction
from hashlib import sha256
import json
import os
from math import ceil
from pathlib import Path
from random import Random
import sys
import tempfile

from story_qc import PROFILE_FIELDS, PROFILE_VERSIONS, record, require, review_findings


ROOT = Path(__file__).resolve().parents[1]
RELEASE = "v04-2025"
PILOT_CARDS = {"tone-warm", "solo", "signal"}
MAX_PART = 200_000
SEED = "surechigai-2025-12-31"
PERSON_FIELDS = ("age", "lifeContext", "relationship", "intention", *PROFILE_FIELDS)
EPISODE_FIELDS = ("scene", "body", "quote", "focusTopic")


def encoded(value):
    return (json.dumps(value, separators=(",", ":"), ensure_ascii=False) + "\n").encode()


def jsonl(path):
    rows = []
    with path.open(encoding="utf-8") as stream:
        for number, line in enumerate(stream, 1):
            try:
                row = json.loads(line)
                require(isinstance(row, dict), "JSONオブジェクトが必要")
            except (ValueError, TypeError) as exc:
                raise ValueError(f"{path}:{number}: {exc}") from exc
            rows.append(row)
    return rows


def write_file(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() and path.read_bytes() == data:
        return
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(data)
        temp_path = Path(tmp.name)
    try:
        temp_path.chmod(path.stat().st_mode & 0o777 if path.exists() else 0o644)
        temp_path.replace(path)
    finally:
        temp_path.unlink(missing_ok=True)


def read_kind(path, cards, release, kind):
    rows = {}
    for card in cards:
        source = path / kind / (card["id"] + ".jsonl")
        for i, row in enumerate(jsonl(source), 1):
            try:
                ident = record(row, card, release, kind)
                require(ident not in rows, f"重複ID {ident}")
            except (ValueError, KeyError) as exc:
                raise ValueError(f"{source}:{i}: {exc}") from exc
            rows[ident] = row
    return rows


@contextmanager
def batch_lock(target):
    """Writers of different cards can import concurrently. A crash releases this OS lock."""
    token = sha256(str(target.resolve()).encode()).hexdigest()
    name = Path(tempfile.gettempdir()) / ("surechigai-batch-" + token + ".lock")
    with name.open("a+b") as lock:
        if os.name == "nt":
            import msvcrt
            if lock.tell() == 0:
                lock.write(b"0")
                lock.flush()
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        yield


def import_batch(path, card, release, kind, incoming):
    """Merge one batch into one canonical file. Refuse to overwrite an approved ID."""
    require(kind in ("personas", "episodes"), "行種は personas または episodes")
    target = path / kind / (card["id"] + ".jsonl")
    with batch_lock(target):
        previous = jsonl(target) if target.exists() else []
        loaded = {}
        for row in previous:
            ident = record(row, card, release, kind)
            require(ident not in loaded, f"既存台帳でID重複 {ident}")
            loaded[ident] = row
        before = len(loaded)
        authors = set()
        if kind == "episodes":
            authors = {p["personaId"] for p in jsonl(path / "personas" / (card["id"] + ".jsonl"))}
        for row in jsonl(incoming):
            ident = record(row, card, release, kind)
            if kind == "episodes":
                require(row["personaId"] in authors, f"{ident}: 未登録人物")
            require(ident not in loaded or loaded[ident] == row, f"{ident}: 採択済みの同一IDに異なる内容")
            loaded[ident] = row
        if len(loaded) != before:
            write_file(target, b"".join(encoded(loaded[k]) for k in sorted(loaded)))
        return len(loaded) - before


def package(card, people, stories, release, limit):
    """Collect whole people into parts, independent of the selection weights."""
    files, cells = {}, defaultdict(list)
    current, size, part_number = [], 0, 1
    base = {"releaseId": release, "cardId": card["id"]}
    blank_size = len(encoded({**base, "people": []}))
    part = lambda n: f"part-{n:02}.json"
    for p in sorted(people, key=lambda x: x["personaId"]):
        ident = p["personaId"]
        episodes = [{"id": e["episodeId"], **{k: e[k] for k in EPISODE_FIELDS if k in e}}
                    for e in sorted(stories[ident], key=lambda x: x["episodeId"])]
        person = {"id": ident, **{k: p[k] for k in PERSON_FIELDS if k in p},
                  "episodes": episodes}
        person_size = len(encoded(person)) - 1
        require(blank_size + person_size <= limit, f"{ident}: 一人物の本文が分冊上限{limit}バイトを超過")
        if current and blank_size + size + 1 + person_size > limit:
            files[part(part_number)] = encoded({**base, "people": current})
            part_number += 1
            current, size = [], 0
        size += person_size + bool(current)
        current.append(person)
        cells[p["cellId"]].append({"id": ident, "part": part(part_number), "episodeIds": [e["id"] for e in episodes]})
    require(current, f"{card['id']}: 人物が0人")
    files[part(part_number)] = encoded({**base, "people": current})
    index = []
    for z in card["cells"]:
        if z["id"] in cells:
            index.append({"id": z["id"], "weight": z["weight"], "people": cells[z["id"]]})
    files["index.json"] = encoded({**base, "cells": index})
    return files


def verify_pack(files, original_people, original_episodes, card, total_weight, limit):
    """Traverse the encoded index exactly as a reader would and sum the episode mass."""
    index = json.loads(files["index.json"])
    require(index["releaseId"] == RELEASE and index["cardId"] == card["id"], "索引の版・カード参照")
    parts = {key: json.loads(data) for key, data in files.items() if key != "index.json"}
    require(all(len(files[key]) <= limit for key in parts), "分冊上限")
    require(all(p["releaseId"] == index["releaseId"] and p["cardId"] == card["id"]
                for p in parts.values()), "不一致の版・カード参照")
    content = {p: {person["id"]: person for person in part["people"]} for p, part in parts.items()}
    expected_weight = {c["id"]: c["weight"] for c in card["cells"]}
    indexed_people, indexed_stories, seen_cells, used_parts = set(), set(), set(), set()
    layers = index["cells"]
    denominator = sum(z["weight"] for z in layers)
    card_probability = Fraction(card["weight"], total_weight)
    card_sum = Fraction(0)
    for z in layers:
        require(z["id"] not in seen_cells and expected_weight[z["id"]] == z["weight"] > 0, "構成層の確率")
        seen_cells.add(z["id"])
        cell_probability = card_probability * Fraction(z["weight"], denominator)
        cell_sum = Fraction(0)
        for p in z["people"]:
            ident = p["id"]
            original = original_people[ident]
            require(ident not in indexed_people and original["cellId"] == z["id"], f"{ident}: 構成層／二重の人物")
            indexed_people.add(ident)
            used_parts.add(p["part"])
            packed = content[p["part"]][ident]
            require(all(packed.get(k) == original.get(k) for k in PERSON_FIELDS),
                    f"{ident}: 公開用人物票")
            require([e["id"] for e in packed["episodes"]] == p["episodeIds"] and p["episodeIds"], f"{ident}: 索引の話順")
            story_probability = cell_probability / len(z["people"]) / len(p["episodeIds"])
            for e in packed["episodes"]:
                source = original_episodes[e["id"]]
                require(e["id"] not in indexed_stories and source["personaId"] == ident, f"{ident}: 話の参照")
                require(all(e.get(k) == source.get(k) for k in EPISODE_FIELDS), f"{e['id']}: 本文")
                indexed_stories.add(e["id"])
                cell_sum += story_probability
        require(cell_sum == cell_probability, "人物層に足し戻せない")
        card_sum += cell_sum
    require(card_sum == card_probability and used_parts == set(parts), "カード確率・分冊参照")
    require(indexed_people == set(original_people) and indexed_stories == set(original_episodes), "公開件数")
    require(sum(len(p["people"]) for p in parts.values()) == len(indexed_people), "分冊の余分な人物")
    return {z["id"]: {"weight": z["weight"], "people": len(z["people"]),
                      "episodes": sum(len(p["episodeIds"]) for p in z["people"])} for z in layers}


def stratified_samples(card_id, people, stories, count, seed):
    rng = Random(seed + "/" + card_id)
    by_cell = defaultdict(list)
    for person in sorted(people, key=lambda p: p["personaId"]):
        by_cell[person["cellId"]].extend(sorted(e["episodeId"] for e in stories[person["personaId"]]))
    chosen = [rng.choice(ids) for _, ids in sorted(by_cell.items())]
    others = sorted({ident for ids in by_cell.values() for ident in ids} - set(chosen))
    chosen.extend(rng.sample(others, count - len(chosen)))
    rng.shuffle(chosen)
    return chosen


def summary_for_card(card, people, episodes, stories, pack, cells, samples):
    index = len(pack["index.json"])
    parts = [len(data) for name, data in pack.items() if name != "index.json"]
    lengths = {key: [len(e[key]) for e in episodes] for key in ("body", "quote")}
    return {
        "people": len(people), "episodes": len(episodes), "cellCounts": cells,
        "indexBytes": index, "partBytes": parts, "firstDrawBytes": [index + min(parts), index + max(parts)],
        "textLengths": {k: {"min": min(x), "max": max(x), "mean": round(sum(x) / len(x), 1)} for k, x in lengths.items()},
        "publicBytes": index + sum(parts), "samples": samples,
        "rangePerPerson": [min(len(stories[p["personaId"]]) for p in people), max(len(stories[p["personaId"]]) for p in people)],
        "source": {"calculation": card["calcRef"], "ageWeights": {z["id"]: z["weight"] for z in card["cells"]}},
    }


def build(args):
    release_dir = ROOT / "data" / RELEASE
    model = json.loads((release_dir / "model.json").read_text(encoding="utf-8"))
    card_by_id = {card["id"]: card for card in model["cards"]}
    require(model["releaseId"] == RELEASE and len(card_by_id) == len(model["cards"]), "モデルの版・カードID")
    require(sum(card["weight"] for card in card_by_id.values()) == model["totalWeight"], "モデルのカード総枠")
    base = ROOT / "editorial"
    if args.pilot:
        base = base / "pilot"
    if args.missing:
        card_id, first, last = args.missing
        require(card_id in card_by_id and 0 < int(first) <= int(last) and args.per_person > 0, "担当IDの指定")
        files = {kind: base / kind / (card_id + ".jsonl") for kind in ("personas", "episodes")}
        owned = {kind: {record(row, card_by_id[card_id], RELEASE, kind) for row in jsonl(path)} if path.exists() else set()
                 for kind, path in files.items()}
        missing = []
        for i in range(int(first), int(last)+1):
            person = f"{card_id}-p{i:03}"
            if person not in owned["personas"]:
                missing.append(person)
            for j in range(1, args.per_person+1):
                ident = f"{person}-e{j:02}"
                if ident not in owned["episodes"]:
                    missing.append(ident)
        print("\n".join(missing) if missing else "担当範囲の欠番は0件")
        return
    if args.merge:
        kind, card_id, incoming = args.merge
        require(card_id in card_by_id, "モデルにないカード")
        n = import_batch(base, card_by_id[card_id], RELEASE, kind, Path(incoming))
        print(f"{card_id}: {n}件を追加")
        return
    ids = PILOT_CARDS if args.pilot else set(card_by_id)
    if args.card:
        require(args.card in ids, f"対象外のカード {args.card}")
        ids = {args.card}
    else:
        for kind in ("episodes", "personas"):
            extras = {f.stem for f in (base / kind).glob("*.jsonl")} - ids
            require(not extras, f"{kind} に対象外の原稿 {extras}")
    cards = [c for c in model["cards"] if c["id"] in ids]
    people = read_kind(base, cards, RELEASE, "personas")
    episodes = read_kind(base, cards, RELEASE, "episodes")
    stories = defaultdict(list)
    for e in episodes.values():
        author = people.get(e["personaId"])
        require(author and author["cardId"] == e["cardId"], f"{e['episodeId']}: 人物参照")
        if e["promptVersion"] in PROFILE_VERSIONS:
            require(any(e["focusTopic"] in note["topics"] for note in author.get("profile", [])),
                    f"{e['episodeId']}: 場面に続く本人の手記がありません")
        stories[e["personaId"]].append(e)
    require(set(stories) == set(people), "採択話のない人物")
    findings = review_findings(list(episodes.values()), people)
    reviewed = {}
    review_file = base / "decisions.jsonl"
    if review_file.exists():
        for r in jsonl(review_file):
            key = r.get("issueId")
            require(isinstance(key, str) and key not in reviewed and r.get("decision") == "accept"
                    and isinstance(r.get("reason"), str) and r["reason"].strip(), "判断台帳の書式")
            reviewed[key] = r["reason"]
    for finding in findings:
        finding["resolution"] = reviewed.get(finding["issueId"])
    pending = sum(f["resolution"] is None for f in findings)

    mode = "pilot" if args.pilot else "release"
    report_path = ROOT / "docs/qa" / (f"{mode}-pack" + (f"-{args.card}" if args.card else "") + ".json")
    if args.report:
        report_path = args.report
    report = {
        "releaseId": RELEASE, "mode": mode, "sampleSeed": args.seed,
        "people": len(people), "episodes": len(episodes), "cards": {}, "batches": {},
        "findings": findings, "pending": pending, "outputBytes": 0,
    }
    prepared = {}
    for card in cards:
        key = card["id"]
        local_people = {k: v for k, v in people.items() if v["cardId"] == key}
        local_episodes = {k: v for k, v in episodes.items() if v["cardId"] == key}
        n = len(local_episodes)
        represented = {p["cellId"] for p in local_people.values()}
        if args.pilot:
            require(len(local_people) == 4 and all(len(stories[p]) == 5 for p in local_people), f"{key}: 試作は4人×5話")
        else:
            require(300 <= n <= 1000, f"{key}: 採択{n}話、必要数300〜1,000")
            require(represented == {z["id"] for z in card["cells"] if z["weight"] > 0}, f"{key}: 人物のない正の構成層")
        sample_count = 10 if args.pilot else min(n, max(12, ceil(n * 0.03), len(represented)))
        samples = stratified_samples(key, local_people.values(), stories, sample_count, args.seed)
        pack = package(card, local_people.values(), stories, RELEASE, args.part_bytes)
        cells = verify_pack(pack, local_people, local_episodes, card, model["totalWeight"], args.part_bytes)
        summary = summary_for_card(card, local_people.values(), local_episodes.values(), stories, pack, cells, samples)
        report["cards"][key] = summary
        report["outputBytes"] += summary["publicBytes"]
        prepared[key] = pack
    for row in sorted(episodes.values(), key=lambda e: e["episodeId"]):
        batch = report["batches"].setdefault(row["batchId"], {"episodeIds": [], "promptVersions": [], "acceptedTextBytes": 0})
        batch["episodeIds"].append(row["episodeId"])
        if row["promptVersion"] not in batch["promptVersions"]:
            batch["promptVersions"].append(row["promptVersion"])
        batch["acceptedTextBytes"] += len((row["body"] + row["quote"]).encode())
    checks = {f"{key}/{name}": sha256(blob).hexdigest() for key, pack in prepared.items() for name, blob in pack.items()}
    report["sha256"] = checks
    out = args.output or (release_dir / "episodes")
    edition_path = out.parent / "edition.json"
    edition = encoded({"releaseId": RELEASE, "mode": mode, "cardIds": list(prepared)})
    if args.verify:
        for key, pack in prepared.items():
            for name, data in pack.items():
                require((out / key / name).read_bytes() == data, f"{key}/{name}: 公開物が台帳と不一致")
        if not args.card:
            require(edition_path.read_bytes() == edition, "edition.json: 配信段階が検収済みの分冊と不一致")
    # Record the reading queue before failing the editorial gate; no partial release is written.
    write_file(report_path, (json.dumps(report, indent=2, ensure_ascii=False) + "\n").encode())
    require(not pending, f"未判断の指摘{pending}件。{report_path} の findings を確認")
    if not (args.verify or args.check or args.card):
        if args.pilot and out.exists():
            require(not any(f.parent.name not in PILOT_CARDS for f in out.glob("*/index.json")),
                    "試作の書き出し先に本番索引があります。別途 --output で試作用ディレクトリを指定してください")
        for key, pack in prepared.items():
            for name, data in pack.items():  # parts first, then that card's new index
                write_file(out / key / name, data)
        # Switch the entry points only after every selected index and part exists.
        write_file(edition_path, edition)
    print(f"{mode}: {len(cards)}枚、{len(people)}人、{len(episodes)}話、{report['outputBytes']:,} bytes、未判断0件")
    print(report_path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pilot", action="store_true", help="試作3枚の4人×5話を検査してパック")
    parser.add_argument("--card", help="指定する1枚だけの制作検収。公開JSONは書き出さない")
    parser.add_argument("--check", action="store_true", help="機械検査と抽出記録のみ。公開物の書き換えなし")
    parser.add_argument("--verify", action="store_true", help="台帳から復元し、既存の公開物とバイト照合")
    parser.add_argument("--output", type=Path, help="索引・分冊を格納する episodes ディレクトリ。親に edition.json を書き出す")
    parser.add_argument("--report", type=Path, help="検査記録の保存先")
    parser.add_argument("--part-bytes", type=int, default=MAX_PART, help="1分冊の非圧縮バイト上限（既定200000）")
    parser.add_argument("--seed", default=SEED, help="差戻し後の別標本を作るときに変更")
    parser.add_argument("--missing", nargs=3, metavar=("CARD", "FROM_PERSON", "TO_PERSON"), help="担当した連番のうち未収録の人物・話IDを表示")
    parser.add_argument("--per-person", type=int, default=5, help="欠番を探すときの一人物の予定話数")
    parser.add_argument("--merge", nargs=3, metavar=("ROW_KIND", "CARD", "FILE"), help="既存IDを保持してJSONL1バッチを取り込む")
    args = parser.parse_args()
    try:
        require(0 < args.part_bytes <= MAX_PART, "分冊上限を1〜200000で指定")
        build(args)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        sys.exit(str(exc))


if __name__ == "__main__":
    main()
