(() => {
  "use strict";

  function node(tag, content) {
    const element = document.createElement(tag);
    if (content !== undefined) element.textContent = content;
    return element;
  }

  function link(label, url) {
    const anchor = node("a", label);
    anchor.href = url;
    return anchor;
  }

  const num = (value, digits = 5) => value.toLocaleString("ja-JP", {maximumFractionDigits: digits});
  const pc = (value, digits) => num(value, digits) + "%";
  const game = (value) => pc(value, 1);
  const signed = (value) => (value > 0 ? "+" : "") + num(value, 5);

  function table(caption, headings, rows) {
    const wrapper = node("div");
    wrapper.className = "method-scroll";
    wrapper.style.overflowX = "auto";
    wrapper.setAttribute("role", "region");
    wrapper.setAttribute("aria-label", caption);
    wrapper.tabIndex = 0;
    const grid = node("table");
    grid.className = "method-table";
    grid.append(node("caption", caption));
    const head = grid.createTHead().insertRow();
    for (const title of headings) {
      const column = node("th", title);
      column.scope = "col";
      head.append(column);
    }
    const body = grid.createTBody();
    for (const fields of rows) {
      const row = body.insertRow();
      fields.forEach((content, index) => {
        const field = node(index === 0 ? "th" : "td");
        if (index === 0) field.scope = "row";
        field.append(content);
        row.append(field);
      });
    }
    wrapper.append(grid);
    return wrapper;
  }

  function inputLink(calc, key) {
    const item = calc.inputs[key];
    return link(key + " · " + item.locator, item.url);
  }

  function referenceTable(calc, keys, title) {
    return table(title, ["セルと掲載箇所", "値", "分母", "何を数えたか"], keys.map(key => {
      const row = calc.inputs[key];
      return [inputLink(calc, key), row.value + row.unit, row.denominator, row.answer + " ／ " + row.scope];
    }));
  }

  function population(calc) {
    const layers = calc.strata;
    const sum = field => layers.reduce((total, row) => total + row[field], 0);
    const values = [
      ["全国20〜49歳", calc.population], ["有配偶", sum("married")], ["未婚", sum("neverMarried")],
      ["離別・死別", sum("formerlyMarried")], ["補完後も配偶不詳", sum("unknown")],
    ];
    const p = node("p");
    const first = layers[0];
    p.append("たとえば" + first.label + "の総数は" + num(first.population) + "人。配偶不詳" +
      num(first.unknown) + "人を除いた" + num(first.knownMarital) + "人を分母に、有配偶" +
      num(first.married) + "人を割ると" + pc(first.m * 100, 4) + "になる。これを同じ層の全員に戻す。 ",
      inputLink(calc, first.sourceRefs.population.married));
    return [table("10月1日の人数", ["区分", "人"], values.map(([name, value]) => [name, num(value)])), p];
  }

  function sourceList(calc) {
    const list = node("ul");
    for (const info of Object.values(calc.sources)) {
      const li = node("li");
      li.append(link(info.institution + "　" + info.title, info.url), "（公表 " + info.publication + "）");
      list.append(li);
    }
    const primary = node("p");
    primary.append("国勢調査の問8で配偶者の有無を、第17回出生動向基本調査の問16で現在の交際と希望を、問18で知り合ったきっかけを確かめられる。 ",
      link("国勢調査票", "https://www.stat.go.jp/data/kokusei/2025/pdf/chosahyo.pdf"),
      " ／ ", link("第17回独身者調査票（問16・18）", "https://www.ipss.go.jp/ps-doukou/j/doukou17/NFS17_SQ_Sample.pdf#page=7"));
    return [list, primary];
  }

  function branchTable(model, calc) {
    return table("12層を足し戻した大分類", ["状態", "層 h の条件を含む式", "未丸め", "整数枠からの率"],
      model.groups.map(group => {
        const item = calc.groups[group.id];
        return [group.label, item.formula, pc(item.rawPercent), game(item.displayPercent)];
      }));
  }

  function rounding(model, calc) {
    const rows = model.groups.map(group => calc.groups[group.id]);
    const withExtra = rows.filter(row => row.extra).sort((a, b) => a.remainder - b.remainder);
    const withoutExtra = rows.filter(row => !row.extra).sort((a, b) => b.remainder - a.remainder);
    const floorSum = rows.reduce((total, row) => total + row.floor, 0);
    const detail = table("分類の端数台帳", ["状態", "理論枠", "床", "端数", "追加", "確定"],
      rows.map(row => [row.label, num(row.quota, 7), num(row.floor), num(row.remainder, 7),
        row.extra ? "1" : "0", num(row.weight)]));
    const notes = [detail, node("p", "整数部を足すと" + num(floorSum) + "枠。配り直すのは" + num(model.totalWeight-floorSum) + "枠。")];
    if (withExtra.length && withoutExtra.length) {
      const last = withExtra[0], next = withoutExtra[0];
      notes.push(node("p", "最後の一枠は「" + last.label + "」。次の「" + next.label + "」との端数差は" +
        num(last.remainder-next.remainder, 7) + "枠だった。ここまで電卓を借りておいて、届け先は架空の人物である。"));
    }
    return notes;
  }

  function alternatives(model, calc) {
    const base = node("p", "各行はほかの条件を固定した再計算。各列の分母は全" + num(model.totalWeight) + "枠。");
    const grid = table("仮定を一つ変えたときの大分類（整数枠）",
      ["動かした仮定", ...model.groups.map(g => g.label)], [
        ["採用値", ...model.groups.map(g => num(g.weight))],
        ...calc.scenarios.map(s => [s.title, ...model.groups.map(g => num(calc.groups[g.id].sensitivity[s.id].weight))]),
      ]);
    const notes = node("ul");
    for (const s of calc.scenarios) {
      const li = node("li");
      li.append(node("strong", s.title), "　", s.explanation);
      // One link per source fits the reading tab. Each underlying cell is listed in the private ledger.
      const perSource = new Map();
      for (const key of s.sourceRefs) perSource.set(calc.inputs[key].sourceId, calc.inputs[key].url);
      for (const [id, url] of perSource) li.append("　", link("原表 " + id, url));
      notes.append(li);
    }
    return [base, grid, notes];
  }

  function workedExamples(calc) {
    const h = calc.strata[0];
    const direct = calc.cards["tone-warm"], proxy = calc.cards.signal;
    const term = (row) => row.strata.find(one => one.stratum === h.id);
    const first = term(direct), second = term(proxy);
    const refs = h.sourceRefs;
    const input = key => calc.inputs[key].value;
    function auditLine(row, slice) {
      return "この層の寄与は " + num(slice.s, 8) + " × " + num(slice.q, 8) + " × " + num(slice.r, 8) +
        " × 100 = " + pc(slice.contributionPercent, 7) + "。12層合計 " + pc(row.rawPercent, 7) + "。" +
        "その親の確定枠内での取り分は " + num(row.quota, 7) + " 枠、公開値は " + num(row.weight) + " 枠（" +
        game(row.displayPercent) + "）。";
    }
    const directText = node("p");
    directText.append(h.label + "。母集団の重みは " + num(h.population) + " ÷ " + num(calc.population) + "。有配偶は " +
      num(h.married) + " ÷ " + num(h.knownMarital) + "。既婚回答者本人の肯定2区分 " +
      input("ME25-h1") + "% と " + input("ME25-h2") + "% を足す。前二つは同じ人口表で確認できる値で、最後に全年齢の評価を掛けるところが外挿になる。 ",
      inputLink(calc, refs.population.married), " ／ ", inputLink(calc, "ME25-h1"));
    const privateText = node("p");
    privateText.append(h.label + "の交際中を (" + num(h.neverMarried) + " × " + num(h.b) + " ＋ " +
      num(h.formerlyMarried) + " × " + num(h.f) + ") ÷ " + num(h.knownMarital) + " で数える。年末の新規はさらに " +
      num(h.t) + " 倍。アプリ回答者の割合 " + input("MY25-app-n") + "/" + input("MY25-all-n") +
      " に、そのうちの1年未満 " + input("MY25-app-y0") + "% を掛け、交際全体の1年未満 " +
      input("MY25-all-y0") + "% で割ると " + pc(h.A*100, 5) + "。ここで「アプリにも印を付けた」を「主な出会いがアプリ」と読む仮定が入る。 ",
      inputLink(calc, "MY25-app-y0"));
    return [
      node("h4", "紙と電卓で二枚を追う"),
      node("h5", direct.title + "　人口表から入る"),
      directText, node("p", auditLine(direct, first)),
      node("h5", proxy.title + "　分母を逆にたどる"),
      privateText, node("p", auditLine(proxy, second)),
    ];
  }

  function cardDetail(model, calc, card) {
    const row = calc.cards[card.id];
    const group = calc.groups[card.categoryId];
    const section = node("section");
    section.className = "method-card";
    const heading = node("h4", card.title);
    heading.tabIndex = -1;
    const formula = node("p");
    formula.append(node("strong", "式　"), row.formula + "。分類内の条件率 r は " + row.conditionFormula + "。");
    const evidence = node("p");
    evidence.append(node("strong", "原表から先の仮定　"), row.assumption);
    section.append(heading, node("p", group.label + " ／ " + card.eligibility), formula, evidence);
    if (["everyday", "detour"].includes(card.id)) {
      section.append(node("p", "A = " + calc.definitions.A + "。E = " + calc.definitions.E + "。"));
    }

    const conditional = referenceTable(calc, row.conditionRefs, "条件率 r を作ったセル");
    section.append(conditional);
    const labels = new Map(calc.strata.map(layer => [layer.id, layer.label]));
    section.append(table("各層で掛けた値。右端だけ%表示", ["層", "人口比 s", "分類率 q", "条件率 r", "s × q × r × 100"],
      row.strata.map(item => [labels.get(item.stratum), num(item.s, 8), num(item.q, 8), num(item.r, 8),
        pc(item.contributionPercent, 7)])));
    section.append(node("p", "12層の右端を合計すると " + pc(row.rawPercent, 7) + "。親「" + group.label +
      "」が受け取った " + num(group.weight) + " 枠に " + num(row.rawPercent, 7) + " ÷ " + num(group.rawPercent, 7) +
      " を掛けると、理論枠 " + num(row.quota, 7) + "。床 " + num(row.floor) + "、端数 " + num(row.remainder, 7) +
      "、追加 " + (row.extra ? "1" : "0") + "。最終 " + row.weight + "/" + model.totalWeight +
      " = " + game(row.displayPercent) + "（" + row.rarity + "）。表示桁の丸めはこの段落の最後にだけ適用する。"));
    section.append(table("このカードを引いた後に選ぶ年齢層",
      ["年齢", "全人口への寄与", "カード内の未丸め比", "年齢枠", "丸め差(pt)", "仮定を動かした幅"],
      row.ageCells.map(a => {
        const variants = Object.values(a.sensitivity).filter(v => v !== null);
        return [a.ageMin + "〜" + a.ageMax + "歳", pc(a.contributionPercent, 6), pc(a.rawPercent, 5),
          num(a.weight) + "/" + num(calc.cellTotal), signed(a.errorPoints),
          pc(Math.min(a.rawPercent, ...variants), 3) + "〜" + pc(Math.max(a.rawPercent, ...variants), 3)];
      })));
    section.append(node("p", "同じ年齢の男女区分の寄与を足し、このカード全体の未丸め比で割る。右端の幅は、各代替仮定でこのカードに正の理論比がある場合について示す。仕事・家族構成・台詞はこの計算の外で設定する。"));
    section.append(table("別仮定でのこのカード（レアは確定枠から）", ["仮定", "未丸め", "最終枠", "率", "レア"],
      calc.scenarios.map(s => {
        const entry = row.sensitivity[s.id];
        return [s.title, pc(entry.rawPercent, 6), num(entry.weight), game(entry.displayPercent), entry.weight ? entry.rarity : "0枠"];
      })));
    section.append(referenceTable(calc, row.sourceRefs.filter(key => !row.conditionRefs.includes(key)),
      "親の分母・人口比・交際率に使った全セル"));
    return {section, heading};
  }

  function showPrivate(container, model, calc) {
    if (container.firstElementChild) return;
    const navigator = node("div");
    navigator.setAttribute("role", "group");
    navigator.setAttribute("aria-label", "詳細を読むカード");
    const panel = node("div");
    const buttons = new Map();
    const show = (card, focus) => {
      for (const [id, button] of buttons) button.setAttribute("aria-pressed", String(id === card.id));
      const {section, heading} = cardDetail(model, calc, card);
      panel.replaceChildren(section);
      if (focus) heading.focus();
    };
    const rows = model.cards.map(card => {
      const rec = calc.cards[card.id];
      const button = node("button", card.title);
      button.type = "button";
      button.className = "method-select";
      button.onclick = () => show(card, true);
      buttons.set(card.id, button);
      const sources = [...new Set(rec.conditionRefs.map(key => calc.inputs[key].sourceId))];
      const sourceLinks = node("span");
      sources.forEach((source, index) => {
        const key = rec.conditionRefs.find(key => calc.inputs[key].sourceId === source);
        if (index) sourceLinks.append(" ／ ");
        sourceLinks.append(link(source + " 原表", calc.inputs[key].url));
      });
      return [button, game(rec.displayPercent), rec.rarity, sourceLinks];
    });
    navigator.append(table("題を選ぶと、その一枚の計算と分母を表示する", ["カード", "排出率", "レア", "条件率の原表"], rows));
    const file = node("p");
    file.append(link("全セル台帳（CSV）", "./docs/research/sources.csv"), " ／ ",
      link("元の計算明細（JSON）", "./data/" + model.releaseId + "/calculations.json"));
    container.append(navigator, ...workedExamples(calc), panel, file);
    show(model.cards[0], false);
  }

  window.renderMethodology = function renderMethodology(root, model, calc) {
    if (model.releaseId !== calc.releaseId || model.referenceDate !== calc.referenceDate) {
      throw new Error("抽選表と計算台帳の版が一致しません。");
    }
    const field = name => root.querySelector('[data-method="' + name + '"]');
    root.querySelector('[data-measure="total"]').textContent = num(model.totalWeight);
    root.querySelector('[data-measure="date"]').textContent = model.referenceDate.replace(/^(\d+)-(\d+)-(\d+)$/, "$1年$2月$3日");
    field("population").replaceChildren(...population(calc));
    field("sources").replaceChildren(...sourceList(calc));
    field("branches").replaceChildren(branchTable(model, calc));
    field("rounding").replaceChildren(...rounding(model, calc));
    field("alternatives").replaceChildren(...alternatives(model, calc));
    const disclosure = field("disclosure");
    const container = field("private");
    const reveal = () => {
      if (disclosure.open) showPrivate(container, model, calc);
      else container.replaceChildren();
    };
    root.querySelector("[data-disclose]").onclick = () => {
      disclosure.open = true;
      reveal();
    };
    disclosure.ontoggle = reveal;
    reveal();
  };
})();
