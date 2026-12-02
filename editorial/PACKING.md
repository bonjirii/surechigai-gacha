# 編集原稿を配信する

原稿はカード別のUTF-8 JSONL。人物票は `personas/<cardId>.jsonl`、完成した場面は `episodes/<cardId>.jsonl` に置く。試作時はどちらも `editorial/pilot` 以下、本番は `editorial` 以下を使う。人物票の年齢は公開モデルの `ageMin` と `ageMax` に収め、本人の関係と期間を `constraints` に記す。[執筆指示](BRIEF.md)・[モデル裁定](../docs/research/model-decisions.md)

本文改稿版の人物票には性別 `gender`、職業 `occupation`、手記 `profile` がある。手記の各節に本人の見出し `heading` と本文 `text`、そこに含まれる話題 `topics` を記す。共通の話題は `passion`（熱中）、`talk`（話したいこと）、`worry`（悩み）、`turn`（転機）、`wish`（今後）、`love`（恋愛観・近況）。パートナーのいる人には `relationship`（現在の関係）、`meeting`（馴れ初め）、`feelings`（自分の気持ち）もある。各人の話題を編集時に照合するための印で、一節にいくつ付けてもよい。読者に見えるのは本人の見出しと文章。

各話の `promptVersion` は `v2`。その場面からつながる話題を `focusTopic` に置く。人物票で最初にその話題を含む一節を本文の次に出し、残りは執筆順に読める。改稿前に端末へ保存した出会いは当時の文章で開く。

## 中断したバッチを再開する

例えば試作の `tone-warm-p001` から `p004` に各5話を担当する場合、次のコマンドで未着のIDを出す。1行は人物一人か、実際に読める一場面。人物を先に固定し、抜けた場面だけを執筆する。本番の特定の人物の予定話数が違う場合は `--per-person` でその数を指定できる。

```sh
python3 -B scripts/pack_stories.py --pilot --missing tone-warm 1 4
```

書いた行をまとめて追加する場合は、人物と場面をそれぞれ一つのファイルにして取り込む。部分納品も可。同じIDの同じ内容は何度渡しても一行。すでにあるIDの内容が異なる場合は、ファイル全体を照合してから追加を中止する。編集判断による改稿は該当行を正本で直し、理由と再読結果をQA記録に残す。取り込みはカード・行種ごとに排他し、全行が照合できてから一括置換する。

```sh
python3 -B scripts/pack_stories.py --pilot --merge personas tone-warm /tmp/personas.jsonl
python3 -B scripts/pack_stories.py --pilot --merge episodes tone-warm /tmp/episodes.jsonl
```

## 検査と試読

`--check` で機械検査・固定シードの標本抽出・メモリ上の分冊復元を行う。本文をNFKC、空白・句読点を除いた形にして、同じ本文を検出すると差し戻す。別の一言を付けても新しい話には数えない。本文の5文字集合については、珍しい5文字から候補を絞り、Jaccard係数が0.70以上になる組をカード横断で抽出する。冒頭8字が4話以上続く箇所や、別の人物の間で18字以上の一文を4話以上共有する箇所も確認する。

機械が拾う候補には、短い発話の一致、目安の字数からの逸脱、連絡先の様式、勝ち負け・占い調の表現、構造化された関係・交際期間と矛盾しうる言い回しがある。目視で同じ一文に見えるか、同じ人物の記憶として成立するかは編集者が本文と人物票を対で読む。`docs/qa/pilot-pack.json`（本番は `release-pack.json`）の `findings` に指摘と対象IDが並ぶ。原稿を改めるか、正当に残す理由を `editorial/pilot/decisions.jsonl`（本番は `editorial/decisions.jsonl`）へ `issueId`、`decision`（accept）、`reason` で記録する。IDは指摘対象の本文と台詞に依存する。改稿後は新たな判断が必要になる。全件検査で重複IDや本文の複製、構造・参照・年齢・期間の不整合があれば公開用データを出力しない。

各カードの `samples` は、収録された全構成層から先に各1話を引き、残数を全件から無作為に補った試読標本。試作は各10話、本番は各層を含み最低12話・3%以上。 `--seed 別標本の名前 --report 記録先` で差し戻し後の別標本を固定できる。指摘対象・極端な長さ・条件の弱い人物は別枠で読む。編集時の読了ID、所見、重大・軽微・差し戻し件数、対応をQA記録に残す。`batches` から執筆指示の版・採択ID・バイト数を照合できる。

```sh
python3 -B scripts/pack_stories.py --pilot --check
python3 -B scripts/check_packing.py
```

## 分冊と再現

パックはチェックと同じ入力を使い、1人分が分冊をまたがる直前で切る。各分冊は非圧縮200,000バイト以内。単発の初回は、カード選択後にそのカードの索引と選ばれた人の分冊を各1個読む。索引の `episodeIds` と各分冊の `people[].episodes[].id` を照合し、原稿の年齢・暮らし・関係・本人の意思・場面・本文・台詞、話→人物→層→カードの確率を検査する。[配信スクリプト](../scripts/pack_stories.py)

```sh
python3 -B scripts/pack_stories.py --pilot
python3 -B scripts/pack_stories.py --pilot --verify
```

本番は `--pilot` を外す。対象カード全件が300〜1,000話を収録し、各正の年齢層に人物がいることが出力条件。最初の一枚だけを点検するときは `--card カードID` で制作途中のQA記録だけを作れる。本番の公開物がある状態で試作を再現するときは、別の `--output` を指定する。検査記録には索引と各分冊の非圧縮バイト数、SHA-256と標本が入る。実際の抽選はカードの整数枠に続いて層の重み、層内の人物、その人の話の順に行う。
