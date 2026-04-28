# ChatGPT Remote MCP

Cloud Run に公開配置することを前提にした、最小の remote MCP サーバー実装です。**Cloud Run IAM 認証ではなく、アプリ側 OAuth/OIDC Bearer token 検証で保護します。**

## 動作確認済み構成

- ChatGPT（Business/Enterprise の Developer Mode）から Google OAuth 経由でログインし、MCP ツールを呼び出すことに成功しています。
- 認証には `google-auth-library` の `getTokenInfo()` を使用。Google のアクセストークンは opaque（JWT ではない）なため、JWT 検証ではなく tokeninfo エンドポイントへの問い合わせで検証します。

```
ChatGPT
  ↓ /.well-known/oauth-protected-resource を取得
  ↓ authorization_servers: ["https://accounts.google.com"] を確認
  ↓ Google OAuth フロー（ChatGPT が自動で実施）
  ↓ Authorization: Bearer <google-access-token>
MCP サーバー（このコード）
  ↓ getTokenInfo() で Google に問い合わせ
  ↓ audience / email を検証
  ↓ ツール実行
```

## 実装内容

- `POST /mcp` で MCP Streamable HTTP transport を提供
- `GET /.well-known/oauth-protected-resource` で OAuth Protected Resource Metadata を提供
- `Authorization: Bearer <token>` を必須化
- Google `tokeninfo` エンドポイントでトークンを検証（audience チェックあり）
- `ALLOWED_EMAILS` によるメールアドレスベースのアクセス制御
- ツール一覧:
  - `whoami` — 認証済みユーザー情報とトークンメタデータを返す
  - `hello` — "Hello from MCP!" を返す

## 環境変数

| Name              | Required | Description                                                                |
| ----------------- | -------- | -------------------------------------------------------------------------- |
| `OIDC_AUDIENCE`   | yes      | Google OAuth クライアント ID（`xxxxx.apps.googleusercontent.com`）。       |
| `ALLOWED_EMAILS`  | no       | 許可するメールアドレス。カンマ区切り。未設定の場合は全員許可。             |
| `REQUIRED_SCOPES` | no       | 必須 scope。Google トークンには scope claim がないため通常は未設定でよい。 |
| `PORT`            | no       | 既定値は `8080`。Cloud Run では自動注入される。                            |

## ローカル実行

`.env` ファイルを作成：

```
OIDC_AUDIENCE=<your-client-id>.apps.googleusercontent.com
ALLOWED_EMAILS=your@gmail.com
```

起動：

```bash
npm install
npm run dev
```

## Cloud Run デプロイ

Cloud Run は `--allow-unauthenticated` で公開。セキュリティはアプリ側の Bearer token 検証で担保します。

```bash
gcloud run deploy chatgpt-remote-mcp \
  --source . \
  --region asia-northeast1 \
  --allow-unauthenticated \
  --set-env-vars "OIDC_AUDIENCE=<your-client-id>.apps.googleusercontent.com,ALLOWED_EMAILS=your@gmail.com"
```

デプロイ後、`https://<service-url>/mcp` を ChatGPT Developer Mode のアプリ設定に入力します。

## ChatGPT Developer Mode での設定手順

1. ChatGPT の Workspace Settings → Apps → Create
2. MCP サーバー URL: `https://<service-url>/mcp`
3. 認証方式: OAuth を選択
4. 表示されたコールバック URL を Google Cloud Console の「承認済みのリダイレクト URI」に登録
5. OAuth クライアント ID とシークレットを入力
6. スコープ: `openid email profile`
7. 作成後、チャットでアプリを選択 → Google ログイン → ツール呼び出し

## Google Cloud Console での設定

- OAuth 同意画面 → 公開ステータス: **テスト中**（外部ユーザー向けに審査不要）
- テストユーザーに許可したいアカウントを登録
- 承認済みのリダイレクト URI に ChatGPT のコールバック URL を登録

テスト中ステータスのアプリは、テストユーザーとして登録されていないアカウントでは Google 側で `access_denied` が返ります。サーバー側の `ALLOWED_EMAILS` と合わせて二重に制御できます。

## セキュリティテスト結果

不正リクエストのパターンをひととおり試した結果：

| テスト                                         | 結果                    |
| ---------------------------------------------- | ----------------------- |
| Authorization ヘッダーなし                     | 401                     |
| 壊れたトークン                                 | 401                     |
| audience が違う正規トークン（gcloud token 等） | 401                     |
| 別ヘッダー名で偽装                             | 401                     |
| GET でバイパス試み                             | 401                     |
| JSON インジェクション                          | 401（処理前に弾かれる） |
| パストラバーサル                               | 404                     |
| 許可外メールアドレスのトークン                 | 403                     |

## 動作確認済みの挙動（whoami ツール呼び出し結果）

```json
{
  "ok": true,
  "issuer": "https://accounts.google.com",
  "scopes": ["email", "userinfo.email", "openid"]
}
```

Google OAuth 経由での認証が正常に機能していることを確認。

## 設計上の判断メモ

- **Google アクセストークンは JWT ではない** ため `jose` による JWT 検証は使えない。`getTokenInfo()` で Google に都度問い合わせる方式を採用。
- **ALLOWED_EMAILS が空の場合は全員許可**。Google OAuth 同意画面のテストユーザー制限と組み合わせることで多層防御になる。
- **Cloud Run IAM 認証は使わない**。ChatGPT からのアクセスは `--allow-unauthenticated` が必要なため、認証はすべてアプリ層で完結させる。
- ツール実行前の scope チェックは `requireBearerAuth` ミドルウェア層のみで行う。tool handler 内で generic Error を投げても HTTP 403 にはならず JSON-RPC internal error になるため、二重チェックは削除済み。
- **`x-forwarded-proto` / `x-forwarded-host` は無検証で信用している**。OAuth Protected Resource Metadata の `resource` URL 生成に使っているため、Cloud Run 以外の環境ではヘッダー偽装のリスクがある。本実装は Cloud Run での実験用途を前提としており、本番利用する場合は `PUBLIC_BASE_URL` 等で URL を固定することを推奨。
