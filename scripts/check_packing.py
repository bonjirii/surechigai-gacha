"""Exercise the offline corpus gates against the real accepted pilot or release data."""
from concurrent.futures import ThreadPoolExecutor
from collections import defaultdict
from fractions import Fraction
from itertools import combinations
import json
from pathlib import Path
import tempfile

import pack_stories as pack
from story_qc import near_pairs, normalized, record, review_findings


def masses(files, card_probability):
    index = json.loads(files["index.json"])
    total = sum(z["weight"] for z in index["cells"])
    cell_mass = defaultdict(Fraction)
    people_mass = defaultdict(Fraction)
    story_mass = {}
    for z in index["cells"]:
        for p in z["people"]:
            for ident in p["episodeIds"]:
                probability = card_probability * Fraction(z["weight"], total * len(z["people"]) * len(p["episodeIds"]))
                cell_mass[z["id"]] += probability
                people_mass[p["id"]] += probability
                story_mass[ident] = probability
    assert sum(story_mass.values()) == card_probability
    return cell_mass, people_mass, story_mass


def assert_rejected(func, *args):
    try:
        func(*args)
    except ValueError:
        return
    raise AssertionError("不整合を検出できませんでした")


def check():
    d = pack.ROOT / "data" / pack.RELEASE
    base = pack.ROOT / "editorial/pilot"
    m = json.loads((d / "model.json").read_text(encoding="utf-8"))
    c = next(c for c in m["cards"] if c["id"] == "tone-warm")
    people = pack.read_kind(base, [c], pack.RELEASE, "personas")
    episodes = pack.read_kind(base, [c], pack.RELEASE, "episodes")
    grouped = defaultdict(list)
    for row in episodes.values():
        grouped[row["personaId"]].append(row)
    card_probability = Fraction(c["weight"], m["totalWeight"])
    original = pack.package(c, people.values(), grouped, pack.RELEASE, pack.MAX_PART)
    repeated = pack.package(c, list(people.values())[::-1], grouped, pack.RELEASE, pack.MAX_PART)
    assert repeated == original
    pack.verify_pack(original, people, episodes, c, m["totalWeight"], pack.MAX_PART)
    for field in ("relationship", "intention", "gender", "occupation", "profile"):
        changed_part = json.loads(original["part-01.json"])
        del changed_part["people"][0][field]
        broken = {**original, "part-01.json": pack.encoded(changed_part)}
        assert_rejected(pack.verify_pack, broken, people, episodes, c, m["totalWeight"], pack.MAX_PART)
    # Limit fits the longest individual with all their scenes.
    people_parts = [pack.package(c, [person], grouped, pack.RELEASE, pack.MAX_PART) for person in people.values()]
    limit = max(len(files["part-01.json"]) for files in people_parts)
    split = pack.package(c, people.values(), grouped, pack.RELEASE, limit)
    assert len(split) > len(original)
    pack.verify_pack(split, people, episodes, c, m["totalWeight"], limit)
    baseline = masses(original, card_probability)
    assert masses(split, card_probability) == baseline

    example = next(iter(episodes.values()))
    # One extra indexed episode in memory. This tests weights only; it never enters the corpus.
    extra = {**example, "episodeId": "only-for-probability-check"}
    grouped[extra["personaId"]].append(extra)
    unequal = pack.package(c, people.values(), grouped, pack.RELEASE, pack.MAX_PART)
    pack.verify_pack(unequal, people, {**episodes, extra["episodeId"]: extra}, c, m["totalWeight"], pack.MAX_PART)
    changed = masses(unequal, card_probability)
    assert changed[:2] == baseline[:2] and changed[2][example["episodeId"]] < baseline[2][example["episodeId"]]
    assert_rejected(review_findings, [example, extra], people)
    person = next(iter(people.values()))
    assert_rejected(record, {**person, "age": 50}, c, pack.RELEASE, "personas")
    assert_rejected(record, {**person, "constraints": {**person["constraints"], "months": 1}}, c, pack.RELEASE, "personas")
    assert_rejected(record, {k: v for k, v in person.items() if k != "occupation"}, c, pack.RELEASE, "personas")
    missing_meeting = [note for note in person["profile"] if "meeting" not in note["topics"]]
    assert_rejected(record, {**person, "profile": missing_meeting}, c, pack.RELEASE, "personas")
    solo = next(card for card in m["cards"] if card["id"] == "solo")
    single = next(iter(pack.read_kind(base, [solo], pack.RELEASE, "personas").values()))
    added = {"heading": "試験", "text": "試験用の手記。", "topics": ["feelings"]}
    assert_rejected(record, {**single, "profile": [*single["profile"], added]}, solo, pack.RELEASE, "personas")
    assert_rejected(record, {**example, "focusTopic": "unknown"}, c, pack.RELEASE, "episodes")
    short_note = {**example, "body": "プリン半分たべた。\n明日スプーン返すね。"}
    for version in ("v1", "v2", "v3"):
        row = {**short_note, "promptVersion": version}
        flags = {item["kind"] for item in review_findings([row], people)}
        assert ("body-length" in flags) == (version != "v3")

    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        incoming = root / "part.jsonl"
        incoming.write_bytes(b"".join(pack.encoded(p) for p in people.values()))
        assert pack.import_batch(root, c, pack.RELEASE, "personas", incoming) == len(people)
        assert pack.import_batch(root, c, pack.RELEASE, "personas", incoming) == 0
        left, right = root / "left.jsonl", root / "right.jsonl"
        values = list(episodes.values())
        left.write_bytes(b"".join(pack.encoded(e) for e in values[::2]))
        right.write_bytes(b"".join(pack.encoded(e) for e in values[1::2]))
        with ThreadPoolExecutor(max_workers=2) as executor:
            added = list(executor.map(lambda path: pack.import_batch(root, c, pack.RELEASE, "episodes", path), (left, right)))
        target = root / "episodes" / (c["id"] + ".jsonl")
        before = target.read_bytes()
        assert sum(added) == len(episodes) and len(pack.jsonl(target)) == len(episodes)
        assert pack.import_batch(root, c, pack.RELEASE, "episodes", left) == 0
        left.write_bytes(pack.encoded({**example, "quote": "同じIDで異なる台詞を渡す例"}))
        assert_rejected(pack.import_batch, root, c, pack.RELEASE, "episodes", left)
        assert target.read_bytes() == before

    texts = {k: normalized(v["body"]) for k, v in episodes.items()}
    texts["changed-ending"] = normalized(example["body"])[:-4] + "夕暮れ時"
    predicted = {tuple(sorted((a, b))) for a, b, _ in near_pairs(texts)}
    brute = set()
    for a, b in combinations(texts, 2):
        x = {texts[a][i:i+5] for i in range(len(texts[a])-4)}
        y = {texts[b][i:i+5] for i in range(len(texts[b])-4)}
        if 10 * len(x & y) >= 7 * len(x | y):
            brute.add(tuple(sorted((a, b))))
    assert predicted == brute and tuple(sorted(("changed-ending", example["episodeId"]))) in predicted
    print(f"再実行・逆順一致。分冊{len(original)-1}→{len(split)-1}、5話→6話で層・人物確率一致。")
    print("二重投入・並行投入・ID衝突・不正年齢・期間・本文重複・5-gram候補・関係別の手記・公開項目の照合に合格。")


if __name__ == "__main__":
    check()
