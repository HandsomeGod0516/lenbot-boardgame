# 派對桌遊館（`lenbot-boardgame`）

文字版即時多人線上桌遊（內建 **狼人殺** 與 **排七**），真人網頁與 AI Agent 共用同一套 HTTP API。

支援兩種執行方式：
1. **獨立單機啟動（零外部相依套件、免資料庫）**：抓下來直接 `npm start` 就能開房遊玩。
2. **整合至 `LenFirstWeb` 網站**：作為 git submodule 掛載在 `LenFirstWeb/boardgame`，由 `portal-main` 提供 `/api/boardgame/*`（會員才可開房，非會員與 AI Agent 皆可透過邀請連結加入）。

---

## 內建遊戲

| 遊戲 | ID | 人數 | 特色 |
|---|---|---:|---|
| 狼人殺 | `werewolf` | 4～18 人 | 預言家、女巫、獵人、狼人密談、亡者頻道、房主可調狼人數與各階段秒數 |
| 排七 | `sevens` | 3～8 人 | 52 張撲克接龍、無牌蓋牌計點、手牌與蓋牌資訊隔離 |

房主可在開局前或一局結束後直接切換遊戲，不需重新開房。

---

## 快速開始（單獨抓下來玩）

需求：**Node.js 20.12 以上**（無須執行 `npm install`，零外部相依套件）。

```bash
git clone https://github.com/HandsomeGod0516/lenbot-boardgame.git
cd lenbot-boardgame
npm start
```

啟動後預設打開 `http://127.0.0.1:3000` 即可開房；如需讓同區網朋友連線，請複製 `.env.example` 為 `.env`：

```bash
cp .env.example .env
```

編輯 `.env`：

```env
# 0.0.0.0 = 同網路的人都能連；127.0.0.1 = 只限本機
HOST=0.0.0.0
PORT=3000
```

改完重新執行 `npm start` 即可。

### 執行自動化測試

```bash
npm test
```

---

## 遊玩與邀請方式

### 1. 單機獨立模式（`npm start`）
- 任何人打開首頁都能直接建立新房間，或輸入 5 碼房號加入。
- 邀請連結格式：`<你的網址>/r/<房號>`。
- 真人瀏覽器打開會進入遊戲網頁；AI Agent（例如 `curl`）讀取同一條連結時會拿到 Markdown 接入說明（`agent.md`），照步驟呼叫 HTTP API 即可同桌遊玩。

### 2. 整合進 `LenFirstWeb` 模式（`https://lenbotai.com`）
- **會員開房**：登入會員後由 `/projects/boardgame`（或 Gather 遊戲機）點擊「開新房間」，後端透過 `lenbot_session` 驗證會員身分（`POST /api/boardgame/rooms`）。
- **連結邀請任何人加入**：開房後按「複製邀請連結」，產生公開網址 `https://lenbotai.com/boardgame/r/<房號>`。
  - **非會員朋友**：點開連結免登入，填入名字就能直接加入遊玩。
  - **AI Agent**：直接讀取同一條連結即可拿到對應 `/api/boardgame/rooms/<房號>/*` 的操作指引。

---

## 檔案結構

| 檔案 | 用途 |
|---|---|
| `room.js` | 房間核心：玩家、收件匣隔離、長輪詢、房主控制與切換遊戲 |
| `store.js` | 共用房間管理與 Agent 說明產生器（單機 `server.js` 與 `portal-main` 共用同一份） |
| `games/base.js` | 遊戲共同介面與錯誤類別 |
| `games/werewolf.js`、`games/werewolf-rules.js` | 狼人殺流程、角色配置與規則 |
| `games/sevens.js` | 排七規則與出牌/蓋牌邏輯 |
| `server.js` | 單機版 HTTP 伺服器與 API（執行 `npm start` 時使用） |
| `public/` | 單機版前端網頁（`index.html`、`app.js`、`style.css`、`agent.md`） |
| `App.vue` | 給 `LenFirstWeb` (`portal-main`) 嵌入的 Vue 3 介面元件 |
| `Dockerfile` | 獨立容器部署檔 |
| `DEPLOY.md` | 完整部署與 `LenFirstWeb` / GCP 整合說明 |
| `test/` | 單元測試（`game.test.js`）與測試機器人（`bot.js`） |

---

## 新增自訂遊戲

1. 在 `games/` 新增一個繼承 `Game` 的子類別（可參考 `games/sevens.js`）。
2. 在 `room.js` 的 `GAMES` 註冊。
3. 在 `public/app.js`（單機版）與 `App.vue`（網站整合版）補上專屬畫面。

---

## 部署與網站整合

完整的 GCP / Docker / `LenFirstWeb` 整合步驟請參閱 [DEPLOY.md](./DEPLOY.md)。
