"""Independently audit the v04-2025 release against the source ledger."""
import csv
import json
from bisect import bisect_right
from collections import Counter, defaultdict
from fractions import Fraction
from itertools import accumulate
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
RELEASE = ROOT / "data/v04-2025"
CARDS = {
    "married": ("tone-warm", "tone-between", "tone-frayed"),
    "single": ("solo", "open"),
    "continued": ("pages", "years"),
    "new": ("signal", "everyday", "detour"),
}
AGES = range(20, 50, 5)


def source_cells():
    with (ROOT / "docs/research/sources.csv").open(encoding="utf-8") as source:
        rows = list(csv.DictReader(source))
    assert len({r["cell_id"] for r in rows}) == len(rows), "duplicate source ID"
    return {r["cell_id"]: Fraction(r["value"]) for r in rows}


def apportion(counts, seats):
    """Sort fractional remainders; tied quantities use the published identifier."""
    total = sum(counts.values())
    quotas = {key: value * seats / total for key, value in counts.items()}
    result = {key: value.numerator // value.denominator for key, value in quotas.items()}
    residual = sorted(quotas, key=lambda key: (result[key] - quotas[key], key))
    for key in residual[:seats - sum(result.values())]:
        result[key] += 1
    assert sum(result.values()) == seats
    return result


def equivalent_residents(cells, scenario="baseline"):
    """Work in numbers of people. The card rows must exhaust each input stratum."""
    assert scenario in {"baseline", "duration2015", "recruit2023"}
    totals = {card: defaultdict(Fraction) for group in CARDS.values() for card in group}
    survey_recent = cells["MY25-all-y0"] / 100
    shorter_continued = (cells["MY25-all-y1"] + cells["MY25-all-y2"]) / (100 - cells["MY25-all-y0"])
    app_among_recent = cells["MY25-app-n"] * cells["MY25-app-y0"] / (cells["MY25-all-n"] * cells["MY25-all-y0"])
    t = survey_recent
    if scenario == "duration2015":
        t = sum(cells[f"CM15-t{i}"] for i in range(3)) / 100
    for age in AGES:
        for sex in ("m", "f"):
            prefix = f"C25-{age}-{sex}-"
            n = cells[prefix + "n"]
            known = n - cells[prefix + "unknown"]
            married = cells[prefix + "married"]
            never = cells[prefix + "never"]
            former = cells[prefix + "formerly"]
            assert married + never + former == known

            never_rate = cells[f"J17-partner-{sex}{age}"] / 100
            former_rate = never_rate if age < 35 else cells[f"J17-formerly-{sex}35"] / 100
            partners = never * never_rate + former * former_rate
            if scenario == "recruit2023":
                partners = (never + former) * cells["RB23-love"] / 100
            alone = never + former - partners
            available = cells[f"J17-want-{sex}{min(age, 30)}"]
            unavailable = cells[f"J17-none-{sex}{min(age, 30)}"]
            everyday_among_rest = sum(cells[f"J17-meet-{route}-{sex}"] for route in ("school", "work", "parttime")) / (100 - cells[f"J17-meet-online-{sex}"])

            warm = married * (cells["ME25-h1"] + cells["ME25-h2"]) / 100
            between = married * cells["ME25-h3"] / 100
            recent = partners * t
            starting_on_app = recent * app_among_recent
            starting_in_daily_life = (recent - starting_on_app) * everyday_among_rest
            first_years = (partners - recent) * shorter_continued
            open_to_dating = alone * available / (available + unavailable)

            people = {
                "tone-warm": warm,
                "tone-between": between,
                "tone-frayed": married - warm - between,
                "solo": alone - open_to_dating,
                "open": open_to_dating,
                "pages": first_years,
                "years": partners - recent - first_years,
                "signal": starting_on_app,
                "everyday": starting_in_daily_life,
                "detour": recent - starting_on_app - starting_in_daily_life,
            }
            assert sum(people.values()) == known
            assert min(people.values()) > 0
            for card_id, count in people.items():
                totals[card_id][age] += count * n / known
    return totals


def independent_model(cells, scenario="baseline"):
    people = equivalent_residents(cells, scenario)
    by_card = {card: sum(ages.values()) for card, ages in people.items()}
    by_group = {group: sum(by_card[card] for card in cards) for group, cards in CARDS.items()}
    assert sum(by_group.values()) == sum(cells[f"C25-{age}-all-n"] for age in AGES)
    groups = apportion(by_group, 1000)
    slots = {}
    for group, cards in CARDS.items():
        slots.update(apportion({card: by_card[card] for card in cards}, groups[group]))
    ages = {card: apportion({f"age{age}": count for age, count in strata.items()}, 10000)
            for card, strata in people.items()}
    return groups, slots, ages, by_card, by_group


def rarity_for(percent):
    for boundary, level in [(10, "N"), (5, "R"), (1, "SR"), (Fraction(3, 10), "SSR")]:
        if percent >= boundary:
            return level
    return "UR"


def read_json(name):
    with (RELEASE / name).open(encoding="utf-8") as f:
        return json.load(f)


def same_number(actual, expected, label):
    # JSON carries finite decimal readings of the rational calculation.
    assert abs(Fraction(str(actual)) - expected) <= Fraction(1, 10**6), label


def published_row(row, n, population, bucket_size, bucket_population, weight, total_slots):
    quota = n * bucket_size / bucket_population
    floor = quota.numerator // quota.denominator
    same_number(row["rawPercent"], n * 100 / population, "share before rounding")
    same_number(row["quota"], quota, "quota in the parent bucket")
    same_number(row["remainder"], quota - floor, "remainder")
    assert row["floor"] == floor and row["weight"] == weight
    assert row["extra"] is (weight > floor)
    same_number(row["displayPercent"], Fraction(100 * weight, total_slots), "percentage after rounding")


def audit():
    model = read_json("model.json")
    calculations = read_json("calculations.json")
    source = source_cells()
    assert apportion({"b": Fraction(1), "a": Fraction(1)}, 3) == {"a": 2, "b": 1}
    # The release has no UR card. Check both sides of every configured boundary.
    assert [rarity_for(Fraction(w, 10)) for w in (2, 3, 9, 10, 49, 50, 99, 100)] == [
        "UR", "SSR", "SSR", "SR", "SR", "R", "R", "N",
    ]
    groups, slots, ages, by_card, by_group = independent_model(source)
    assert model["releaseId"] == calculations["releaseId"] == RELEASE.name
    assert model["referenceDate"] == calculations["referenceDate"] == "2025-12-31"
    assert model["totalWeight"] == calculations["totalWeight"] == sum(slots.values()) == 1000
    assert model["legacyMap"] == {"solo": "solo", "everyday": "everyday", "swipe": "signal"}
    assert len(model["groups"]) == len(groups)
    assert {g["id"]: g["weight"] for g in model["groups"]} == groups
    assert {c["id"]: c["weight"] for c in model["cards"]} == slots
    assert all(isinstance(v, int) and v > 0 for v in slots.values())
    assert sum((Fraction(weight, 10) for weight in slots.values())) == 100

    ordered = model["cards"]
    assert len(ordered) == len(slots)
    ends = list(accumulate(c["weight"] for c in ordered))
    assigned = Counter(ordered[bisect_right(ends, roll)]["id"] for roll in range(1000))
    assert assigned == slots
    population = sum(by_group.values())
    people_by_age = equivalent_residents(source)
    for group, weight in groups.items():
        published_row(calculations["groups"][group], by_group[group], population,
                      1000, population, weight, 1000)
    for card in ordered:
        card_id = card["id"]
        group = card["categoryId"]
        assert card_id in CARDS[group]
        assert card["rarity"] == rarity_for(Fraction(slots[card_id], 10))
        assert len(card["cells"]) == len(AGES)
        assert {z["id"]: z["weight"] for z in card["cells"]} == ages[card_id]
        published = calculations["cards"][card_id]
        published_row(published, by_card[card_id], population, groups[group],
                      by_group[group], slots[card_id], 1000)
        assert published["rarity"] == card["rarity"]
        assert len(published["strata"]) == 2 * len(AGES)
        assert {h["stratum"] for h in published["strata"]} == {
            f"{sex}{age}" for sex in ("m", "f") for age in AGES
        }
        for h in published["strata"]:
            parts = [Fraction(str(h[k])) for k in ("s", "q", "r")]
            same_number(h["contributionPercent"], parts[0] * parts[1] * parts[2] * 100,
                        (card_id, h["stratum"], "exposed formula"))
        same_number(sum(Fraction(str(h["contributionPercent"])) for h in published["strata"]),
                    by_card[card_id] * 100 / population, "12 stratum contributions")
        for cell in card["cells"]:
            assert cell["id"] == f'age{cell["ageMin"]}'
            assert cell["ageMax"] == cell["ageMin"] + 4
            assert cell["weight"] > 0
        assert {z["id"]: z["weight"] for z in published["ageCells"]} == ages[card_id]
        for stratum in published["ageCells"]:
            exact = people_by_age[card_id][stratum["ageMin"]] / by_card[card_id] * 100
            same_number(stratum["rawPercent"], exact, (card_id, stratum["id"], "age percent"))
            same_number(stratum["displayPercent"], Fraction(stratum["weight"], 100),
                        (card_id, stratum["id"], "age percent after rounding"))

    for scenario in ("duration2015", "recruit2023"):
        g, c, _, n_card, n_group = independent_model(source, scenario)
        for kind, weights, counts in (("groups", g, n_group), ("cards", c, n_card)):
            for key in weights:
                alt = calculations[kind][key]["sensitivity"][scenario]
                assert alt["weight"] == weights[key], (scenario, key)
                same_number(alt["rawPercent"], counts[key] * 100 / population, (scenario, key))
                percent = Fraction(weights[key], 10)
                same_number(alt["displayPercent"], percent, (scenario, key))
                if kind == "cards":
                    assert alt["rarity"] == rarity_for(percent)
    return groups, slots, ages, by_card, by_group


if __name__ == "__main__":
    group_weights, card_weights, _, _, _ = audit()
    print("group slots:", group_weights)
    print("card slots:", card_weights)
