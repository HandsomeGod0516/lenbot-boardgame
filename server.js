import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { GameError } from './games/base.js';
import { createBoardgameStore, listRules, renderAgentGuide } from './store.js';

// 設定寫在 .env；系統已有同名環境變數時以系統為準
const envFile = fileURLToPath(new URL('./.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const BASE_PATH = (process.env.BASE_PATH || '').replace(/\/+$/, '');
const FRAME_ANCESTORS = (process.env.FRAME_ANCESTORS || "'self'").trim();

const store = createBoardgameStore();
store.startCleanup();

const files = {
  '/app.js': ['app.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
};

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    if ((size += c.length) > 8192) throw new GameError('內容太大', 413);
    chunks.push(c);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  } catch { /* 下面統一回錯 */ }
  throw new GameError('請求內容必須是 JSON 物件');
}

const readPublic = file => readFile(new URL(`./public/${file}`, import.meta.url), 'utf8');
const escapeHtml = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function originOf(req) {
  const host = /^[\w.:[\]-]+$/.test(req.headers.host || '') ? req.headers.host : `localhost:${PORT}`;
  const proto = req.headers['x-forwarded-proto']?.split(',')[0].trim() === 'https' ? 'https' : 'http';
  return `${proto}://${host}`;
}

function agentGuide(req, code) {
  return renderAgentGuide({
    apiBase: `${originOf(req)}${BASE_PATH}/api`,
    roomCode: code,
  });
}

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, {
    'Content-Type': `${type}; charset=utf-8`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': `default-src 'self'; img-src 'self' data:; frame-ancestors ${FRAME_ANCESTORS}`,
  });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

function stripBasePath(pathname) {
  if (!BASE_PATH) return pathname;
  if (pathname === BASE_PATH) return '/';
  if (pathname.startsWith(`${BASE_PATH}/`)) return pathname.slice(BASE_PATH.length);
  return null;
}

async function route(req, res) {
  const url = new URL(req.url, 'http://x');
  const path = stripBasePath(url.pathname);
  if (path === null) throw new GameError('找不到這個路徑', 404);

  if (req.method === 'GET') {
    if (Object.hasOwn(files, path)) {
      const [file, type] = files[path];
      return send(res, 200, await readPublic(file), type);
    }
    if (path === '/agent.md' || path === '/api/agent-guide') {
      const code = url.searchParams.get('room') || undefined;
      return send(res, 200, agentGuide(req, code), 'text/markdown');
    }
    // 邀請連結：瀏覽器拿到網頁，其他程式直接拿到 Agent 說明；網頁內也附同一份說明
    const invite = path.match(/^\/r\/([A-Za-z0-9]{5})$/);
    if (path === '/' || invite) {
      const guide = agentGuide(req, invite?.[1].toUpperCase());
      res.setHeader('Vary', 'Accept');
      if (invite && !(req.headers.accept || '').includes('text/html')) return send(res, 200, guide, 'text/markdown');
      const html = (await readPublic('index.html'))
        .replaceAll('{{BASE_PATH}}', () => BASE_PATH)
        .replace('{{AGENT_GUIDE}}', () => escapeHtml(guide));
      return send(res, 200, html, 'text/html');
    }
    if (path === '/api/rules') {
      return send(res, 200, listRules(url.searchParams.get('game')));
    }
    if (path === '/healthz') return send(res, 200, { ok: true });
  }

  const entered = (room, body) => {
    const p = body.takeoverSeat != null
      ? room.takeover(body.takeoverSeat, body.name, { kind: body.kind })
      : room.join(body.name, body.kind);
    return send(res, 201, {
      room: room.code,
      token: p.token,
      seat: p.seat,
      game: room.gameId,
      gameName: room.info.name,
      rules: room.rules(),
      ...(p.kind === 'agent' && { guide: agentGuide(req, room.code) }),
    });
  };

  if (req.method === 'POST' && path === '/api/rooms') {
    const body = await readJson(req);
    const room = store.createRoom();
    try { return entered(room, body); } catch (e) { store.deleteRoom(room.code); throw e; }
  }

  const m = path.match(/^\/api\/rooms\/([A-Za-z0-9]{5})\/(join|poll|action|seats)$/);
  if (!m) throw new GameError('找不到這個路徑', 404);
  const room = store.getRoom(m[1]);
  if (m[2] === 'seats' && req.method === 'GET') return send(res, 200, room.publicSeats());
  if (m[2] === 'join' && req.method === 'POST') return entered(room, await readJson(req));

  const player = store.findPlayer(room, req.headers.authorization);

  if (m[2] === 'poll' && req.method === 'GET') {
    const num = (k, d, max) => {
      const n = Number(url.searchParams.get(k) ?? d);
      return Number.isFinite(n) ? Math.min(Math.max(n, 0), max) : d;
    };
    const ac = new AbortController();
    res.on('close', () => ac.abort());
    const data = await room.poll(player, num('since', 0, Number.MAX_SAFE_INTEGER), num('wait', 0, 25) * 1000, ac.signal);
    if (!res.destroyed) send(res, 200, data);
    return;
  }
  if (m[2] === 'action' && req.method === 'POST') {
    const body = await readJson(req);
    player.lastSeen = room.touched = Date.now();
    room.act(player, body);
    return send(res, 200, { ok: true });
  }
  throw new GameError('不支援的方法', 405);
}

http.createServer((req, res) => {
  route(req, res).catch(e => {
    if (!(e instanceof GameError)) console.error(e);
    if (!res.headersSent && !res.destroyed) send(res, e.status || 500, { error: e instanceof GameError ? e.message : '伺服器錯誤' });
  });
}).on('error', e => {
  console.error(e.code === 'EADDRINUSE' ? `連接埠 ${PORT} 已被占用，請修改 .env 的 PORT 後再啟動` : e.message);
  process.exit(1);
}).listen(PORT, HOST, () => {
  console.log('派對桌遊館伺服器已啟動（單機模式），關閉這個視窗就會停止。');
  if (HOST !== '0.0.0.0') return console.log(`  http://${HOST}:${PORT}${BASE_PATH || ''}`);
  console.log('用下列其中一個網址開房，邀請連結才能給別人用（通常是 Wi-Fi 或乙太網路那個）：');
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const a of list) {
      if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) {
        console.log(`  http://${a.address}:${PORT}${BASE_PATH || ''}  （${name}）`);
      }
    }
  }
});
