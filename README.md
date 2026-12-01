# すれちがい。｜他人の恋愛事情ガチャ

> 街ですれ違うあの人の、知らない恋愛事情。

現代日本に暮らす架空の20〜49歳の人とすれ違い、その人の暮らしを一場面だけ読むWebガチャです。同じカードでも人物と出来事が変わります。図鑑から前に出会った人を開くと、そのときの一言をもう一度読んで共有できます。

**このリポジトリはv0.4のスマホ試読段階です。** 2025年モデルの4分類・10カードを確定し、最初の3カードに12人・60話を収録しました。量産目標は各300話です。手元ですぐ読むには、データと絵を内蔵したHTMLを保存し、JavaScriptが動くブラウザで開いてください。最初の2回は同じカードを引いた別々の人です。[60話のスマホ試読版](docs/qa/preview.html)・[進捗](docs/PROGRESS.md)

既存の公開先はGitHub Pagesです。制作はワークパッケージごとのブランチで進め、Claudeがpush・PR作成・マージを担当します。[公開サイト](https://bonjirii.github.io/surechigai-gacha/)・[企画書とv0.4追記](SPEC.md)・[実行計画](docs/MASTER_PLAN.md)

## データと遊び方

- 単発と10連があります。作品名、関係の分類、カード名、本人の一言が結果の上部に並びます。10連では読みたい人の行を選んで共有できます。
- 最初の図鑑には空欄が10個あります。獲得した種類と累計の出会いを別々に数え、最近の30件を表示します。本番の端末記録は直近100件とカードごとの最新の出会いを保存します。
- 本番モデルは1,000枠です。選んだカードの中で年齢層、人物、その人の一話の順に抽選します。ゲーム内の排出率は原表と仮定から設計した数字です。職業や台詞を含む生活の細部は創作です。[出典のセル台帳](docs/research/sources.csv)・[算定と仮定](docs/research/model-decisions.md)
- 「データについて」は `#about` で直接開けます。全カードの題と率は読者が明細を開いたときに表示します。[公開用原稿](docs/research/methodology.md)

## 手元で動かす

リポジトリ直下を静的HTTPサーバーで配信します。フロントエンドのビルドは不要です。

```sh
python3 -m http.server 8000
```

入口は [index.html](http://127.0.0.1:8000/) と [koibana-gacha.html](http://127.0.0.1:8000/koibana-gacha.html) です。両方が同じHTML、画面資材、版付きのJSONを使います。単発で初めて出会うときに読む物語データは、そのカードの索引と人物を収めた分冊だけです。

## 制作時の検証

リポジトリ直下から実行します。制作環境で検証したバージョンはPython 3.12とNode.js 24です。

```sh
python3 -B scripts/check_model.py
python3 -B scripts/check_packing.py
python3 -B scripts/check_release.py --pilot
node --test --test-isolation=none tests/*.test.mjs
```

モデルの算定、編集原稿、静的な配信ファイルをリポジトリに収めています。本番の全件検収は `scripts/check_release.py` を引数なしで実行します。ブラウザ試験にはPlaywrightと対応ブラウザを使用します。[編集・パック手順](editorial/PACKING.md)・[端末での検収手順](docs/qa/phone-review.md)
