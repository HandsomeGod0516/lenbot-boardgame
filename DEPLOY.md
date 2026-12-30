# 派對桌遊館 — 啟動與部署指南（`DEPLOY.md`）

這份文件說明如何以 **獨立單機**、**Docker 容器**，以及 **整合進 `LenFirstWeb`（GCP `e2-micro` + Cloudflare 橘雲）** 三種方式啟動「派對桌遊館（`lenbot-boardgame`）」。

---

## 方式一：本機單獨下載並啟動（最快）

適合本機與區網朋友直接玩，完全不需要資料庫、也不需要安裝任何 npm 套件。

### 環境需求
- Node.js **20.12 以上**

### 啟動步驟
```bash
git clone https://github.com/HandsomeGod0516/lenbot-boardgame.git
cd lenbot-boardgame

# （選用）若要開放給區網內其他裝置連線
cp .env.example .env
# 將 .env 裡的 HOST 改成 0.0.0.0，PORT 預設 3000

npm start
```

啟動後終端機會列出可用網址：
- 本機開房：`http://127.0.0.1:3000`
- 區網開房：`http://<你的區網IP>:3000`
- 邀請連結：`<網址>/r/<5碼房號>`

> 單機版不驗證會員，任何人都能開房與加入；房間資料存在記憶體，關閉視窗後房間會清空。

---

## 方式二：獨立 Docker 部署

若要把桌遊獨立跑在任何容器平台（單實例）：

```bash
docker build -t lenbot-boardgame .
docker run -d --name boardgame \
  -p 3000:3000 \
  -e HOST=0.0.0.0 \
  -e PORT=3000 \
  -e FRAME_ANCESTORS="'self'" \
  lenbot-boardgame
```

可用環境變數：

| 變數 | 預設值 | 說明 |
|---|---|---|
| `HOST` | `127.0.0.1` | 監聽位址，容器或區網開放請設 `0.0.0.0` |
| `PORT` | `3000` | 監聽連接埠 |
| `BASE_PATH` | *(空)* | 若掛在反向代理子路徑（例 `/boardgame`）時填寫 |
| `FRAME_ANCESTORS` | `'self'` | CSP `frame-ancestors`，允許同源 iframe 嵌入（例 Gather 遊戲機） |

> 注意：房間與長輪詢狀態皆存放於記憶體中，**請固定單一實例（`replicas = 1` / `max-instances = 1`）**，不可水平擴展多台。

---

## 方式三：整合進 `LenFirstWeb` 並部署至 GCP（推薦正式架構）

在 `LenFirstWeb` 中，桌遊核心（`room.js`、`store.js`、`games/*`）與前端（`App.vue`）會直接由 `portal-main`（Nuxt 3 + Nitro）載入並編譯打包：
- **不需額外開 Docker 容器**，零額外記憶體與 Nginx 設定負擔，直接塞進現有 GCP `e2-micro`（1GB RAM）。
- **API 路由風格與其他子專案完全一致**：掛載在 `/api/boardgame/*`。
- **權限規則**：
  - `POST /api/boardgame/rooms`（建立房間）：**限登入會員**（透過 `portal-main` 的 `requireUser` 驗證 `lenbot_session` cookie）。
  - `POST /api/boardgame/rooms/:code/join`、`GET .../poll`、`POST .../action`、`GET /api/boardgame/rules`、`GET /api/boardgame/agent-guide`：**公開存取**，朋友與 AI Agent 憑邀請連結即可加入遊玩。

### 路由總覽（正式站 `https://lenbotai.com`）

| 路徑 | 對象 | 說明 |
|---|---|---|
| `/projects/boardgame` | 登入會員 | 從首頁專案列表進入，自動帶入會員名稱並可開新房間 |
| `/boardgame/r/<房號>` | 所有人 / AI Agent | 會員複製的公開邀請連結；瀏覽器開遊戲頁（免登入），`curl`/Agent 讀取回傳 Markdown 接入說明 |
| `/boardgame` | 所有人 | 公開入口；訪客可輸入 5 碼房號加入，會員也可直接開房 |
| `/boardgame?embed=1&name=名字` | Gather 遊戲機 | 精簡無頂欄嵌入模式，供 Gather 走到遊戲機前以 `<iframe>` 開啟並自動帶入名字 |

### 1. 本機整合開發（Embedded 模式）

```bash
cd LenFirstWeb
git submodule update --init --recursive

# 確保 MySQL 已啟動，並套用新增專案的 DB migration（只需執行一次）
docker exec -i lenbot-mysql mysql \
  --default-character-set=utf8mb4 \
  -uroot -p"$MYSQL_ROOT_PASSWORD" lenbot_db \
  < portal-main/db/migrations/009-add-boardgame.sql

cd portal-main
npm run dev
```

開啟 `http://localhost:3000/projects/boardgame`（會員開房），複製邀請連結後可用無痕視窗開 `http://localhost:3000/boardgame/r/<房號>` 測試非會員加入。

### 2. GCP 正式主機首次套用 DB Migration

推送程式碼到 `LenFirstWeb` `main` 分支後，GitHub Actions（`.github/workflows/deploy-gcp.yml`）會自動完成編譯與同步至 GCP `e2-micro` 並重啟 `portal-main`。

**首次上線只需在 GCP VM 補跑一次 migration SQL**，把 `boardgame` 寫入 `projects` 資料表（並開放給現有使用者）：

```bash
ssh lenbot-gcp
cd /opt/lenbot
source .env

docker exec -i lenbot-mysql mysql \
  --default-character-set=utf8mb4 \
  -uroot -p"$MYSQL_ROOT_PASSWORD" lenbot_db <<'SQL'
SET NAMES utf8mb4;
INSERT IGNORE INTO projects (slug, name, description) VALUES
  ('boardgame', '派對桌遊館', '文字版線上桌遊（狼人殺、排七），會員開房、連結邀請朋友與 AI Agent 同桌');
INSERT IGNORE INTO user_projects (user_id, project_id)
  SELECT u.id, p.id FROM users u JOIN projects p ON p.slug = 'boardgame';
SQL
```

### 3. Cloudflare（橘雲）與 Nginx 確認事項

- `gcp/nginx/templates/lenbotai.https.conf` 已預設：
  - `proxy_buffering off;` 與 `proxy_read_timeout 300s;`（完全支援桌遊 25 秒 HTTP Long-Polling）。
  - `add_header X-Frame-Options "SAMEORIGIN" always;`（允許同源的 Gather 以 `<iframe>` 開啟 `/boardgame?embed=1`）。
- 建議在 Cloudflare 免費版 WAF 對 `POST /api/boardgame/rooms` 與 `POST /api/boardgame/rooms/*/join` 加上簡易 Rate Limiting，避免爬蟲或惡意請求佔用房間名額。
- 由於房間存在 `portal-main` 記憶體內，**重新部署重啟 `portal-main` 會清空進行中的桌遊房間**，建議避開正在開局的時段部署。
