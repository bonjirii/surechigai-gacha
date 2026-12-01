#!/usr/bin/env python3
"""Build the v0.4 lottery and its public calculation ledger from the adopted survey cells."""
import argparse
import csv
import json
from collections import defaultdict
from fractions import Fraction
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RESEARCH = ROOT / "docs" / "research"
RELEASE = "v04-2025"
REFERENCE_DATE = "2025-12-31"
AGE_STARTS = range(20, 50, 5)
TOTAL = 1_000
CELL_TOTAL = 10_000
F = Fraction

GROUPS = {
    "married": ("既婚", "#e5aa95", "M / D"),
    "single": ("恋人なし", "#9cbacb", "1 − M/D − L"),
    "continued": ("継続交際", "#b5abd5", "L × (1 − t)"),
    "new": ("新規交際", "#dec58c", "L × t"),
}
TITLES = {
    "tone-warm": "いつもの二人分", "tone-between": "返事は、日による", "tone-frayed": "言いそびれたまま",
    "solo": "ひとり分の夕方", "open": "誰かに話すなら", "pages": "二巡目の季節", "years": "いつもの待ち合わせ",
    "signal": "画面の向こうから", "everyday": "顔見知りのその先", "detour": "いつもと違う帰り道",
}
FORMULAS = {
    "tone-warm": "円満＋まあ円満", "tone-between": "どちらともいえない", "tone-frayed": "あまり円満でない＋円満でない",
    "open": "H = 希望あり / (希望あり＋特に希望なし)", "solo": "1 − H",
    "pages": "P = (1〜2年＋2〜3年) / (1 − 1年未満)", "years": "1 − P",
    "signal": "A = (アプリ回答人数 / 全回答人数) × P(1年未満 | アプリ回答) / P(1年未満)",
    "everyday": "(1 − A) × E", "detour": "(1 − A) × (1 − E)",
}
ASSUMPTIONS = {
    "married": "全国20〜79歳の既婚者本人の5回答を3区分にまとめる。全年齢の内訳を各年齢層に移す。",
    "single": "希望を聞いたのは異性の友人・恋人・婚約者のいずれもいない未婚者だけ。有効回答の比を恋人なし全体へ移し、35歳以上は同性区分の30〜34歳を使う。",
    "continued": "4月に交際中の子どもがいない未婚者が答えた交際期間を、年末のすべての交際者に移す。",
    "new": "1年未満を年末時点の今年開始とみなす。アプリ回答は複数経路選択を含み、主な経路の代理。残りの学校・仕事割合は開始年不問の18〜34歳未婚者の非ネット内訳を使用する。",
}
SCENARIOS = {
    "populationAge2020": ("人口の年齢構成だけを2020年に戻す", "6つの年齢層の人口比を前回国勢調査の値に置換。各層の男女構成、婚姻と交際の条件率は2025年のまま。", [f"C20-{age}-all-n" for age in AGE_STARTS]),
    "duration2015": ("交際期間を別の調査に置く", "一都三県の20〜39歳・交際中116人の3区分を合計。tだけ30.3%にし、基準のAとPを保つ。", ["CM15-t0", "CM15-t1", "CM15-t2"]),
    "recruit2023": ("交際率を全国のネット調査に置く", "全非有配偶者の交際率を29.7%に置換。元調査の対象外の離別・死別者にも広げる感度試算。", ["RB23-love"]),
    "priorWave2021": ("交際有無を2021年の同じ質問で読む", "未婚と35歳以上離死別の性・年齢対応を維持し、交際率だけを旧波に置換する。", []),
    "youngFormerly": ("若年の離死別にも離死別者の率を使う", "20〜34歳の離別・死別者に同性区分の35〜49歳離死別者の交際率を移す。", ["J17-formerly-m35", "J17-formerly-f35"]),
    "hopeMissingNo": ("希望への不詳を全員「希望なし」に置く", "図2-2の希望率の分母を質問対象者全体とし、希望ありの既知数だけを分子にする。", []),
    "hopeMissingYes": ("希望への不詳を全員「希望あり」に置く", "希望ありの比を1−希望なし÷質問対象者とする。", []),
    "olderHopeNo": ("希望を聞いていない年齢層を一方に寄せる", "35〜49歳の恋人なしを全員「現在希望なし」に置く極端値。", []),
    "olderHopeYes": ("希望を聞いていない年齢層を反対に寄せる", "35〜49歳の恋人なしを全員「現在希望あり」に置く極端値。", []),
    "routeAllPartners": ("仕事・学校を交際者全体の率で代理する", "非アプリの中に移す仕事・学校の率Eを、ネットを含む原表全体の率に置く。アプリの率Aは同じ。", []),
    "unknownMarried": ("残る配偶不詳を全員有配偶とする", "同じ人口層の配偶関係不詳をすべてMに足し、層分母をNにする。", []),
    "unknownUnmarried": ("残る配偶不詳を全員未婚とする", "同じ人口層の配偶関係不詳をすべてBに足し、層分母をNにする。", []),
    "marriedAgeLower": ("年齢外の既婚回答者を動かす・下限", "満20〜49歳は全標本の半数。高年齢の半数をすべて円満側と置き、若い側の肯定比を max(0, 2×肯定比−1) とする。残りは中間と否定の既知比に戻す。", ["ME25-h1", "ME25-h2", "ME25-h3", "ME25-h4", "ME25-h5"]),
    "marriedAgeUpper": ("年齢外の既婚回答者を動かす・上限", "若い側の肯定比を min(1, 2×肯定比) とする同じ標本の逆の境界。", ["ME25-h1", "ME25-h2"]),
}


def read_csv(path):
    with path.open(encoding="utf-8", newline="") as stream:
        return list(csv.DictReader(stream))


def decimal(value, places=10):
    """Only the final presentation step uses floating point."""
    return round(float(value), places)


def rarity(ratio):
    for threshold, label in [(F(10, 100), "N"), (F(5, 100), "R"), (F(1, 100), "SR"), (F(3, 1000), "SSR")]:
        if ratio >= threshold:
            return label
    return "UR"


def allocation(shares, seats):
    """Hamilton apportionment; an exact comparison followed by the stable ID."""
    total = sum(shares.values())
    if total == 0:
        if seats or any(shares.values()):
            raise ValueError("正の枠に割り当てられる比率がない")
        quotas = dict.fromkeys(shares, F(0))
    else:
        quotas = {key: value * seats / total for key, value in shares.items()}
    if any(value < 0 for value in quotas.values()):
        raise ValueError("負の枠")
    floors = {key: int(value) for key, value in quotas.items()}
    remainders = {key: quotas[key] - floors[key] for key in quotas}
    order = sorted(quotas, key=lambda k: (-remainders[k], k))
    extras = set(order[:seats - sum(floors.values())])
    result = {}
    for key in shares:
        result[key] = {
            "quota": decimal(quotas[key]), "floor": floors[key], "remainder": decimal(remainders[key]),
            "extra": key in extras, "weight": floors[key] + int(key in extras),
        }
    assert sum(row["weight"] for row in result.values()) == seats
    return result


def shares_for_layer(values, sex, age, scenario):
    def get(key):
        return values[key]

    pop = {field: f"C25-{age}-{sex}-{field}" for field in ("n", "married", "never", "formerly", "unknown")}
    n, married, never, formerly, unknown = (get(key) for key in pop.values())
    assert n == married + never + formerly + unknown
    denominator = n - unknown
    if scenario == "unknownMarried":
        married += unknown
        denominator = n
    elif scenario == "unknownUnmarried":
        never += unknown
        denominator = n

    wave = "J16" if scenario == "priorWave2021" else "J17"
    b_key = f"{wave}-partner-{sex}{age}"
    f_key = f"{wave}-formerly-{sex}35" if age >= 35 or scenario == "youngFormerly" else b_key
    b, f = get(b_key)/100, get(f_key)/100
    if scenario == "recruit2023":
        b = f = get("RB23-love") / 100

    m = married / denominator
    partners = (never*b + formerly*f) / denominator
    t_base = get("MY25-all-y0")/100
    t = t_base
    if scenario == "duration2015":
        t = sum(get(f"CM15-t{i}") for i in (0, 1, 2))/100
    groups = {"married": m, "single": 1-m-partners, "continued": partners*(1-t), "new": partners*t}
    assert sum(groups.values()) == 1 and all(x >= 0 for x in groups.values())

    married_refs = [f"ME25-h{i}" for i in range(1, 6)]
    warm, almost, between, cool, cold = (get(key)/100 for key in married_refs)
    warm, frayed = warm + almost, cool + cold
    assert warm+between+frayed == 1
    if scenario in ("marriedAgeLower", "marriedAgeUpper"):
        warm = max(0, 2*warm-1) if scenario == "marriedAgeLower" else min(1, 2*warm)
        between = (1-warm)*between/(between+frayed)
        frayed = 1-warm-between

    hope_age = min(age, 30)
    hope_refs = {field: f"J17-{field}-{sex}{hope_age}" for field in ("eligible", "want", "none")}
    eligible, want, none = (get(key) for key in hope_refs.values())
    hope = want/(want+none)
    if scenario == "hopeMissingNo":
        hope = want/eligible
    elif scenario == "hopeMissingYes":
        hope = 1-none/eligible
    elif age >= 35 and scenario in ("olderHopeNo", "olderHopeYes"):
        hope = F(scenario == "olderHopeYes")

    duration_refs = [f"MY25-all-y{i}" for i in (0, 1, 2, 3, 5)]
    assert sum(get(key) for key in duration_refs) == 100
    pages = (get("MY25-all-y1")+get("MY25-all-y2"))/(100-get("MY25-all-y0"))
    app_refs = ["MY25-app-n", "MY25-all-n", "MY25-app-y0", "MY25-all-y0"]
    app = (get(app_refs[0])/get(app_refs[1])) * get(app_refs[2])/get(app_refs[3])
    route_refs = {field: f"J17-meet-{field}-{sex}" for field in ("work", "school", "parttime", "online")}
    work, school, part, net = (get(key) for key in route_refs.values())
    everyday = (work+school+part)/(100 if scenario == "routeAllPartners" else 100-net)
    child = {
        "tone-warm": warm, "tone-between": between, "tone-frayed": frayed, "open": hope, "solo": 1-hope,
        "pages": pages, "years": 1-pages, "signal": app, "everyday": (1-app)*everyday,
        "detour": (1-app)*(1-everyday),
    }
    details = {
        "id": f"{sex}{age}", "label": f"{age}〜{age+4}歳・" + {"m":"男性", "f":"女性"}[sex],
        "ageMin": age, "population": int(n), "knownMarital": int(denominator), "married": int(married),
        "neverMarried": int(never), "formerlyMarried": int(formerly), "unknown": int(unknown),
        "b": decimal(b), "f": decimal(f), "L": decimal(partners), "d": decimal(partners/(1-m)),
        "m": decimal(m), "t": decimal(t), "H": decimal(hope), "P": decimal(pages), "A": decimal(app), "E": decimal(everyday),
        "hopeEligiblePercent": decimal(eligible), "hopeYesPercent": decimal(want), "hopeNoPercent": decimal(none),
        "sourceRefs": {"population": pop, "neverPartner": b_key, "formerPartner": f_key,
                       "hope": hope_refs, "duration": duration_refs, "app": app_refs, "route": route_refs, "married": married_refs},
    }
    return n, groups, child, details


def calculate(values, cards, seats, scenario="baseline"):
    strata = []
    group_sum = defaultdict(F)
    card_sum = defaultdict(F)
    ages = {card: defaultdict(F) for card in cards}
    terms = {card: [] for card in cards}
    refs = {group: set() for group in GROUPS}
    by_group = {group: [card for card, data in cards.items() if data["category"] == group] for group in GROUPS}
    population_wave = "C20" if scenario == "populationAge2020" else "C25"
    total_people = sum(values[f"{population_wave}-{age}-all-n"] for age in AGE_STARTS)
    for age in AGE_STARTS:
        current_age_total = values[f"C25-{age}-all-n"]
        assert sum(values[f"C25-{age}-{sex}-n"] for sex in ("m", "f")) == current_age_total
        age_scale = values[f"{population_wave}-{age}-all-n"] / current_age_total
        for sex in ("m", "f"):
            n, group_shares, child_shares, layer = shares_for_layer(values, sex, age, scenario)
            s = n * age_scale / total_people
            layer["s"] = decimal(s)
            strata.append(layer)
            for group, members in by_group.items():
                q = group_shares[group]
                group_sum[group] += s*q
                raw = layer["sourceRefs"]
                refs[group].update(raw["population"].values())
                if group != "married":
                    refs[group].update([raw["neverPartner"], raw["formerPartner"]])
                if group in ("new", "continued"):
                    refs[group].add("MY25-all-y0")
                assert sum(child_shares[card] for card in members) == 1
                for card in members:
                    r = child_shares[card]
                    assert 0 <= r <= 1
                    contribution = s*q*r
                    card_sum[card] += contribution
                    ages[card][age] += contribution
                    terms[card].append({
                        "stratum": layer["id"], "s": decimal(s), "q": decimal(q), "r": decimal(r),
                        "contributionPercent": decimal(100*contribution),
                    })

    assert sum(group_sum.values()) == sum(card_sum.values()) == 1
    group_records = allocation(group_sum, seats)
    card_records = {}
    for group, members in by_group.items():
        assert sum(card_sum[k] for k in members) == group_sum[group]
        card_records.update(allocation({k: card_sum[k] for k in members}, group_records[group]["weight"]))
    for group, row in group_records.items():
        row.update(rawPercent=decimal(100*group_sum[group]), displayPercent=decimal(100*F(row["weight"], seats)))
    for card, row in card_records.items():
        final = F(row["weight"], seats)
        row.update(rawPercent=decimal(100*card_sum[card]), displayPercent=decimal(100*final), rarity=rarity(final))
    assert sum(row["weight"] for row in card_records.values()) == seats
    if scenario != "baseline":
        age_distribution = {
            card: {f"age{age}": decimal(100*amount/card_sum[card]) if card_sum[card] else None
                   for age, amount in ages[card].items()} for card in cards
        }
        return group_records, card_records, age_distribution

    for group, row in group_records.items():
        row.update(label=GROUPS[group][0], formula="Σₕ sₕ × (" + GROUPS[group][2] + ")",
                   sourceRefs=sorted(refs[group]), sensitivity={})
    for card, row in card_records.items():
        if card_sum[card] <= 0 or row["weight"] == 0:
            raise ValueError(f"{card}: 正の抽選枠を確認できない")
        group = cards[card]["category"]
        condition = cards[card]["source_cells"].split()
        row.update(
            title=TITLES[card], categoryId=group,
            formula=f"Σₕ sₕ × ({GROUPS[group][2]}) × rₕ", conditionFormula=FORMULAS[card],
            assumption=ASSUMPTIONS[group], conditionRefs=condition,
            sourceRefs=sorted(refs[group] | set(condition)), strata=terms[card], sensitivity={},
        )
        assert sum(ages[card].values()) == card_sum[card]
        within = {f"age{age}": ages[card][age]/card_sum[card] for age in AGE_STARTS}
        weights = allocation(within, CELL_TOTAL)
        age_rows = []
        for age in AGE_STARTS:
            key = f"age{age}"
            aged = weights[key]
            pct = 100*within[key]
            final_pct = 100*F(aged["weight"], CELL_TOTAL)
            if within[key] > 0 and not aged["weight"]:
                raise ValueError(f"{card}/{key}: 正の構成層が丸めで消えた")
            age_rows.append({
                "id": key, "ageMin": age, "ageMax": age+4, "contributionPercent": decimal(100*ages[card][age]),
                "rawPercent": decimal(pct), **aged, "displayPercent": decimal(final_pct),
                "errorPoints": decimal(final_pct-pct), "sensitivity": {},
            })
        row["ageCells"] = age_rows
    return group_records, card_records, strata, int(total_people)


def references(rows):
    sources, inputs = {}, {}
    for row in rows:
        key = row["source_id"]
        if key not in sources:
            sources[key] = {
                "title": row["survey"], "institution": row["institution"], "url": row["url"],
                "publication": row["publication_date"], "recruitment": row["recruitment"],
            }
        inputs[row["cell_id"]] = {
            "value": row["value"], "unit": row["unit"], "denominator": row["denominator"], "sourceId": key,
            "url": row["url"], "locator": row["table_locator"], "answer": row["response"], "age": row["age"],
            "sex": row["sex"], "scope": row["scope"], "exclusions": row["exclusions"], "period": row["field_period"],
            "evidence": row["evidence"], "missing": row["missing"],
        }
    return sources, inputs


def scenario_refs(key, fixed, values):
    if key == "priorWave2021":
        return sorted(k for k in values if k.startswith(("J16-partner", "J16-formerly")))
    if key.startswith("hopeMissing"):
        return sorted(k for k in values if k.startswith(("J17-want", "J17-eligible", "J17-none")))
    if key.startswith("olderHope"):
        return sorted(k for k in values if k.startswith(("J17-want", "J17-none")) and k.endswith("30"))
    if key == "routeAllPartners":
        return sorted(k for k in values if k.startswith("J17-meet") and "friends" not in k)
    if key.startswith("unknown"):
        return sorted(k for k in values if k.startswith("C25-") and not "-all-" in k and k.endswith("unknown"))
    return fixed


def summarize(row):
    return {key: row[key] for key in ("rawPercent", "weight", "displayPercent", "rarity") if key in row}


def build(seats):
    survey_rows = read_csv(RESEARCH / "sources.csv")
    coverage = read_csv(RESEARCH / "coverage.csv")
    values = {r["cell_id"]: F(r["value"]) for r in survey_rows}
    assert len(values) == len(survey_rows)
    cards = {r["id"]: r for r in coverage if r["record_type"] == "v0.4"}
    assert cards.keys() == TITLES.keys() == FORMULAS.keys()
    groups, records, strata, headcount = calculate(values, cards, seats)
    ledger_sources, ledger_inputs = references(survey_rows)
    scenarios = []
    for key, (title, description, fixed_refs) in SCENARIOS.items():
        alt_groups, alt_cards, alt_ages = calculate(values, cards, seats, key)
        for target, alternative in [(groups, alt_groups), (records, alt_cards)]:
            for name, row in target.items():
                row["sensitivity"][key] = summarize(alternative[name])
        for card, record in records.items():
            for cell in record["ageCells"]:
                cell["sensitivity"][key] = alt_ages[card][cell["id"]]
        changed_rarity = [name for name in cards if records[name]["rarity"] != alt_cards[name]["rarity"]]
        rank_reversals = []
        for i, a in enumerate(cards):
            for b in list(cards)[i+1:]:
                before = records[a]["weight"] - records[b]["weight"]
                after = alt_cards[a]["weight"] - alt_cards[b]["weight"]
                if (before > 0)-(before < 0) != (after > 0)-(after < 0):
                    rank_reversals.append([a, b])
        scenarios.append({
            "id": key, "title": title, "explanation": description, "sourceRefs": scenario_refs(key, fixed_refs, values),
            "changedRarity": changed_rarity, "changedOrder": rank_reversals,
        })

    header = {"releaseId": RELEASE, "referenceYear": int(REFERENCE_DATE[:4]), "referenceDate": REFERENCE_DATE, "totalWeight": seats}
    group_list = [
        {"id": group, "label": name, "color": color, "weight": groups[group]["weight"]}
        for group, (name, color, _) in GROUPS.items()
    ]
    card_list = []
    for key, definition in cards.items():
        row = records[key]
        cell_list = [{k: v[k] for k in ("id", "ageMin", "ageMax", "weight")} for v in row["ageCells"]]
        card_list.append({
            "id": key, "categoryId": definition["category"], "title": TITLES[key], "eligibility": definition["criterion"],
            "weight": row["weight"], "rarity": row["rarity"], "calcRef": key, "cells": cell_list,
        })
    model = {**header, "groups": group_list, "cards": card_list,
             "legacyMap": {"solo": "solo", "everyday": "everyday", "swipe": "signal"}}
    calculations = {
        **header, "population": headcount, "cellTotal": CELL_TOTAL,
        "units": "rawPercent・displayPercent・contributionPercent は%。s・q・r・H・A・E・P・t・d・L・m・b・f は0〜1。端数は枠単位。計算は有理数のまま行い、ここで示す小数は最大小数10桁。",
        "sourceLedger": "../../docs/research/sources.csv", "sources": ledger_sources, "inputs": ledger_inputs,
        "definitions": {
            "s": "N / ΣN", "D": "N − U = M + B + F", "m": "M / D",
            "L": "(B×b + F×f) / D", "d": "L / (1 − m)", "t": "P(現在の交際が1年未満 | 現在交際中)",
            "H": "希望あり / (希望あり + 特に希望なし)", "P": "(1〜2年 + 2〜3年) / (1 − t)",
            "A": "(アプリ回答人数 / 全回答人数) × P(1年未満 | アプリ回答) / t",
            "E": "(仕事＋学校＋アルバイト) / (100% − ネット)",
            "card": "p_c = Σₕ sₕ × q(g|h) × r(c|g,h)",
            "age": "p(年齢層 | カード) = その年齢層の男女の未丸め寄与合計 / p_c",
            "rounding": f"分類に{seats:,}枠、分類内のカードに分類枠、カード内の年齢層に{CELL_TOTAL:,}枠をそれぞれ最大剰余法で配る。端数同順はIDの昇順。",
        },
        "strata": strata, "groups": groups, "cards": records, "scenarios": scenarios,
    }
    return model, calculations


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "data" / RELEASE, help="生成先ディレクトリ")
    parser.add_argument("--total-weight", type=int, default=TOTAL, help="全分類への整数枠。既定は公開版の1,000")
    args = parser.parse_args()
    if args.total_weight < 1:
        parser.error("全体枠は正の整数")
    model, calculations = build(args.total_weight)
    args.output.mkdir(parents=True, exist_ok=True)
    for name, contents in (("model", model), ("calculations", calculations)):
        # Series to be reviewed and compared in version control. Keep prose readable.
        target = args.output / f"{name}.json"
        target.write_text(json.dumps(contents, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    # The manuscript is HTML-compatible Markdown. Its two printed numerical examples
    # are replaced by the live calculation for the selected release in the app.
    manuscript = (RESEARCH / "methodology.md").read_text(encoding="utf-8")
    before, start, remainder = manuscript.partition("      <!-- 印刷用の代入例。")
    _, end, after = remainder.partition("      <!-- 印刷用ここまで -->\n")
    if not start or not end:
        raise ValueError("公開用原稿の印刷見本の範囲が不明")
    (args.output / "about.html").write_text(before + after, encoding="utf-8")


if __name__ == "__main__":
    main()
