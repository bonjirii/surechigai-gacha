"""Text and relationship checks shared by the corpus packer and batch importer."""
from collections import Counter, defaultdict
from hashlib import sha256
from math import ceil
import re
import unicodedata


PERSONAL_TOPICS = {"passion", "talk", "worry", "turn", "wish", "love"}
PARTNER_TOPICS = {"relationship", "meeting", "feelings"}
PROFILE_FIELDS = ("gender", "occupation", "profile")
PROFILE_VERSIONS = {"v2", "v3"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def plain(row, field, paragraphs=False):
    value = row.get(field)
    require(isinstance(value, str) and value.strip(), f"{field} が空欄です")
    characters = value.replace("\n", "") if paragraphs else value
    require(not any(unicodedata.category(c) in {"Cc", "Zl", "Zp"} for c in characters), f"{field} に不正な改行・制御文字")
    return value


def card_topics(card):
    return PERSONAL_TOPICS if card["categoryId"] == "single" else PERSONAL_TOPICS | PARTNER_TOPICS


def check_profile(row, card):
    plain(row, "gender")
    plain(row, "occupation")
    notes = row.get("profile")
    ident = row["personaId"]
    require(isinstance(notes, list) and notes, f"{ident}: 本人の手記がありません")
    allowed = card_topics(card)
    covered = set()
    for note in notes:
        require(isinstance(note, dict), f"{ident}: 手記の書式")
        plain(note, "heading")
        plain(note, "text", paragraphs=True)
        tags = note.get("topics")
        require(isinstance(tags, list) and tags and all(isinstance(t, str) and t in allowed for t in tags),
                f"{ident}: 関係の分類に合わない手記の話題 {tags}")
        covered.update(tags)
    require(covered == allowed, f"{ident}: 手記に未収録の話題 {sorted(allowed - covered)}")


def record(row, card, release, kind):
    """Return the stable ID after checking a single row's schema and card contract."""
    key = "personaId" if kind == "personas" else "episodeId"
    ident = plain(row, key)
    require(re.fullmatch(r"[a-z][a-z0-9-]*", ident), f"不正なID {ident!r}")
    require(row.get("releaseId") == release and row.get("cardId") == card["id"], f"{ident}: 版またはカード参照")
    if kind == "episodes":
        for field in ("personaId", "scene", "quote", "batchId", "promptVersion"):
            plain(row, field)
        plain(row, "body", paragraphs=True)
        if row["promptVersion"] in PROFILE_VERSIONS:
            require(plain(row, "focusTopic") in card_topics(card), f"{ident}: 場面に続く手記の話題")
        require(row.get("qcStatus") == "accepted", f"{ident}: 採択状態を確認")
        return ident

    for field in ("lifeContext", "relationship", "intention", "routine", "voice"):
        plain(row, field)
    if any(field in row for field in PROFILE_FIELDS):
        check_profile(row, card)
    cells = {c["id"]: c for c in card["cells"]}
    cell = cells.get(row.get("cellId"))
    age = row.get("age")
    require(cell and cell["weight"] > 0 and type(age) is int and 20 <= age <= 49
            and cell["ageMin"] <= age <= cell["ageMax"], f"{ident}: 年齢と構成層")
    group = card["categoryId"]
    category_stances = {
        "tone-warm": "warm", "tone-between": "between", "tone-frayed": "frayed",
        "solo": "solo", "open": "open",
    }
    constraints = row.get("constraints")
    require(isinstance(constraints, dict) and {"categoryId", "stance", "months", "route"} <= constraints.keys(),
            f"{ident}: 人物制約の項目")
    require(constraints["categoryId"] == group and constraints["stance"] == category_stances.get(card["id"], "dating"),
            f"{ident}: カードと本人の状態")
    months = constraints["months"]
    if group in {"new", "continued"}:
        lower, upper = {"new": (0, 11), "continued": (12, age * 12 - 1)}[group]
        if card["id"] == "pages":
            upper = 35
        if card["id"] == "years":
            lower = 36
        require(type(months) is int and lower <= months <= upper, f"{ident}: 交際期間 {months}")
    else:
        require(months is None, f"{ident}: 非交際枝の期間")
    route = {"signal": "app", "everyday": "everyday", "detour": "other"}.get(card["id"])
    require(constraints["route"] == route, f"{ident}: 出会い経路")
    return ident


def normalized(value):
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", value).casefold())


CONTACT = re.compile(r"https?://|[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}|(?:^|[^0-9])0\d{1,4}[-ー ]?\d{1,4}[-ー ]?\d{4}(?!\d)|(?<![\w.])@[a-zA-Z0-9_]{2,}")
LABEL = re.compile(r"当たり[枠人女男]|ハズレ|負け組|勝ち組|恋愛運|あなた[のは].{0,12}(運命|出会うでしょう|相性)|人間の(価値|格)|</?[a-zA-Z]+[\s>]")
TIME_CONFLICT = re.compile(r"(?:付き合(?:って|い始めて)|交際を始めて)(?:もう|まる|から|今年で|ちょうど)*(?:[1-9一二三四五六七八九十]+年|一年)")
SPOUSE = re.compile(r"自分の(?:夫|妻|配偶者)|夫婦になって|妻と暮らす|夫と暮らす")


def near_pairs(texts):
    """Exact Jaccard >= 0.70, pruning with the rare-first prefix bound for set overlap."""
    sets = {ident: {s[i:i + 5] for i in range(len(s) - 4)} for ident, s in texts.items()}
    frequencies = Counter(g for grams in sets.values() for g in grams)
    index = defaultdict(list)
    for ident, grams in sets.items():
        if not grams:
            continue
        ordered = sorted(grams, key=lambda g: (frequencies[g], g))
        length = len(grams)
        prefix = ordered[:length - ceil(7 * length / 10) + 1]
        candidates = {peer for gram in prefix for peer in index[gram]}
        for peer in sorted(candidates):
            other = sets[peer]
            if 10 * min(length, len(other)) < 7 * max(length, len(other)):
                continue
            union = len(grams | other)
            common = len(grams & other)
            if 10 * common >= 7 * union:
                yield ident, peer, round(common / union, 4)
        for gram in prefix:
            index[gram].append(ident)


def review_findings(episodes, people):
    """Structural errors block the pack. Candidate observations need editorial disposition."""
    bodies, quote_ids, opening_ids, bodies_seen = {}, defaultdict(list), defaultdict(list), {}
    repeated_sentences = defaultdict(set)
    figures = []
    by_id = {row["episodeId"]: row for row in episodes}

    def flag(code, ids, note):
        ids = sorted(ids)
        content = "\n".join(code + "|" + key + "|" + by_id[key]["body"] + "|" + by_id[key]["quote"] for key in ids)
        fingerprint = sha256(content.encode()).hexdigest()[:18]
        figures.append({"issueId": f"{code}-{fingerprint}", "kind": code, "episodeIds": ids, "note": note})

    for e in episodes:
        ident, body, quote = e["episodeId"], e["body"], e["quote"]
        norm = normalized(body)
        quote_norm = normalized(quote)
        require(norm and quote_norm, f"{ident}: 本文または一言が記号だけ")
        require(norm not in bodies_seen, f"本文重複 {ident} / {bodies_seen.get(norm)}")
        bodies_seen[norm] = ident
        bodies[ident] = norm
        quote_ids[quote_norm].append(ident)
        opening_ids[norm[:8]].append(ident)
        for sentence in re.split(r"[。！？!?]", body):
            stem = normalized(sentence)
            if len(stem) >= 18:
                repeated_sentences[stem].add(ident)
        length_checks = [("quote", quote, 12, 36)]
        if e["promptVersion"] != "v3":
            lo, hi = (40, 320) if e["promptVersion"] == "v2" else (70, 120)
            length_checks.append(("body", body, lo, hi))
        for field, text, lo, hi in length_checks:
            if not lo <= len(text) <= hi:
                flag(f"{field}-length", [ident], f"{len(text)}字（目安 {lo}〜{hi}）")
        combined = unicodedata.normalize("NFKC", body + "。" + quote)
        for code, pattern in (("contact", CONTACT), ("tone", LABEL)):
            match = pattern.search(combined)
            if match:
                flag(code, [ident], match.group())
        group = people[e["personaId"]]["constraints"]["categoryId"]
        if group == "new" and TIME_CONFLICT.search(combined):
            flag("chronology", [ident], "新規交際の本文に1年以上を示す言い回し")
        if group == "single" and SPOUSE.search(combined):
            flag("relationship", [ident], "恋人なしの人物と本文の配偶関係を照合")
    for matches in quote_ids.values():
        if len(matches) > 1:
            flag("same-quote", matches, "正規化した一言が一致")
    for start, matches in opening_ids.items():
        if len(matches) >= 4:
            flag("same-opening", matches, f"同じ冒頭8字「{start}」が{len(matches)}話")
    for sentence, matches in repeated_sentences.items():
        if len(matches) >= 4 and len({by_id[k]["personaId"] for k in matches}) > 1:
            flag("reused-sentence", matches, f"別人物にまたがり18字以上の同じ一文を{len(matches)}話で使用「{sentence}」")
    for ident, peer, score in near_pairs(bodies):
        flag("near-body", [ident, peer], f"文字5-gramのJaccard類似度 {score}")
    return sorted(figures, key=lambda r: r["issueId"])
