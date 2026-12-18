# BBS.JPNKN.COM サイトプラグイン（Siki）

Siki で [BBS.JPNKN.COM](https://bbs.jpnkn.com/) の板とスレッド、過去ログ倉庫を閲覧し、レスの書き込みとスレッドの作成をするためのサイトプラグインです。

> **注意**: サイトプラグインは Siki 本体と同じ権限で動作します。このプラグインが通信する先は `bbs.jpnkn.com` だけです。ファイル操作や子プロセスの起動はしません。

## 導入

Siki の「設定 › プラグイン › サイトプラグイン」の「登録一覧」から「BBS.JPNKN.COM」を導入します。

以前の Siki に内蔵されていた BBS.JPNKN.COM の対応は、このプラグインに置き換わりました。内蔵の対応で保存したログは、そのまま開けます（サーバー、板とスレッドのキー、レスの番号は内蔵と同じです）。

## 書き込むもの

書き込みは、利用者が Siki で書き込みの操作をしたときだけ行います。送る先と項目は次のとおりで、以前の内蔵の対応（Siki の 2ch 式の書き込み）と同じです。

| 操作 | 送る先 | 送る項目 |
| --- | --- | --- |
| レス | `POST https://bbs.jpnkn.com/test/bbs.cgi` | `submit=書き込む`、時刻（`time`。50〜80 秒前）、板（`bbs`）、スレッド（`key`）、名前（`FROM`）、メール（`mail`）、本文（`MESSAGE`） |
| スレッドの作成 | `POST https://bbs.jpnkn.com/test/bbs.cgi` | `submit=新規スレッド作成`、時刻、板、名前、メール、本文、題名（`subject`） |

- フォームは Shift_JIS で送ります。Shift_JIS にない文字は数値文字参照（`&#…;`）にし、`〜` と `～` は `&#12316;` にします。ヘッダーは `referer`（スレッドか板の URL）、`content-type: application/x-www-form-urlencoded`、`accept: */*`、`upgrade-insecure-requests: 1` です。
- 応答の題名が「書きこみました」のときに、書き込めたものとします。`X-ResNum` ヘッダーがあれば、その番号を自分の書き込みとして Siki に伝えます。
- 「書き込み確認」のページが返ったときは Siki が確認を出し、確認のページの隠し項目（`<!-- 2ch_X:cookie -->` のとき）を、確認して書き込むときにいっしょに送ります（プラグインの保存領域に置き、書き込めたら消します）。
- 応答に「認証URL」があるときは、その URL を載せた確認を出します。ブラウザで認証を済ませてから「書き込む」を押すと、書き込み直します。「認証」「同意」を求められたときも確認にします。応答が `jpnkn.com` の https の URL だけのときは、その URL を Siki のブラウザで開きます。
- エラーの題名と本文（`ERROR`）はそのまま Siki のエラーとして表示します。応答が空のときは「書き込みの応答が空でした」と表示します。

## 対応する URL

| URL | 開くもの |
| --- | --- |
| `https://bbs.jpnkn.com/<板>/` | 板のスレッドの一覧 |
| `https://bbs.jpnkn.com/test/read.cgi/<板>/<スレッド>/` | スレッド |
| `https://bbs.jpnkn.com/test/read.cgi/<板>/<スレッド>/<番号>` | スレッドの指定したレス（`<番号>-<番号>` は先頭のレス） |
| `https://bbs.jpnkn.com/<板>/dat/<スレッド>.dat` | スレッド |

`test` は板にしません。`bbs.jpnkn.com` 以外のホスト（`jpnkn.com`、`api.jpnkn.com` など）は扱いません。

## 動作

- 読み取りには `Monazilla/1.00 SikiSP/<プラグインの版>` の User-Agent を付けます（以前の内蔵の対応も Monazilla の User-Agent で読んでいました）。この User-Agent はワークスペースの読み取りの User-Agent より優先されます。
- 板名と名無しの名前は `SETTING.TXT` の `BBS_TITLE`、`BBS_NONAME_NAME` から、一覧は `subject.txt` から読みます（どちらも Shift_JIS）。
- スレッドは `dat/<スレッド>.dat` を読みます。最初は全体を読み、dat のバイト数を Siki に覚えてもらいます（`ThreadPage.cursor`）。更新では、覚えたバイト数の 1 バイト前から `Range` で読み、そこが改行なら続きのレスだけを足します。改行でなければ（あぼーんなどで dat が書き換わったとき）全体を読み直します。新しいレスがなければ何も変えません。
- `dat/` にないスレッドは `kako/<4桁>/<5桁>/<スレッド>.dat` を探し、あれば過去ログとして開きます。
- dat の `&#039;` と `&#032;` は文字に戻し、本文の Shift_JIS として読めないバイト（U+FFFD）は取り除きます（以前の内蔵の対応と同じ）。
- 名前のあとの slip（`(ﾜｯﾁｮｲ xxxx-yyyy)` など）は Siki が分けて表示します（`siki.thread.slip`）。
- 過去ログ倉庫は板の `kako.html` を読みます。

### 内蔵の対応から変わったこと

- 板 `siki` のアイコンに `sikiapp.net` の favicon を使うのをやめました（既定のアイコンになります）。
- 自分の書き込みの判定に使える応答のヘッダーは `X-ResNum` だけです（内蔵は `X-PosterID` なども見ていました）。

## 開発

Node.js 20 以降が必要です。

| コマンド | 内容 |
| --- | --- |
| `npm test` | `test/` の試験を実行します。サイトと同じ形の応答を試験の中で作り、ネットワークには接続しません。 |
| `npm run typecheck` | TypeScript の型を検査します。 |
| `npm run build` | `dist/index.js` を作ります。 |
| `npm run validate` | ビルドしたうえで、package.json と `dist/index.js` を Siki と同じ規則で検査します。 |
| `npm run pack` | 配布用の `release/jpnkn-<version>.siki-site.zip` を作り、SHA-256 を表示します。 |

`v1.0.0` のようなタグを push すると、GitHub Actions（`release.yml`）が zip を作って Release に添付します。新しい版は、登録一覧（[sikiapp/siki-site-plugins](https://github.com/sikiapp/siki-site-plugins)）の `index.json` の `versions` に追加します。書き込みの宣言（`siki.post`）を変えたときは、登録一覧の `post` も合わせます。

SDK は npm の [`@romtenma/siki-site-plugin-sdk`](https://www.npmjs.com/package/@romtenma/siki-site-plugin-sdk) を使います。スレッドの続きの印（`ThreadPage.cursor`）を扱える版の SDK が要ります。

## ライセンス

MIT
