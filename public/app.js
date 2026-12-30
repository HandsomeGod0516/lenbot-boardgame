const $ = id => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const SUITS = { S: '♠', H: '♥', D: '♦', C: '♣' };
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const cardText = c => SUITS[c[0]] + c.slice(1);
const BASE = (document.querySelector('meta[name="base-path"]')?.content || '').replace(/\/+$/, '');
const DAY_PHASES = ['speech', 'discuss', 'vote', 'lastwords'];

let session = null; // { room, token }
let state = null;
let cursor = 0;
let target = null; // 選中的座號
let card = null; // 選中的牌
let deadline = null;
let sending = false;
let turnKey = '';

async function api(path, { body, signal } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method: body ? 'POST' : 'GET', signal,
    headers: { 'Content-Type': 'application/json', ...(session && { Authorization: `Bearer ${session.token}` }) },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || '連線異常，請稍後再試'), { status: res.status });
  return data;
}

// ---------- 進出房間 ----------
const roomFromUrl = () => {
  const p = BASE && location.pathname.startsWith(BASE) ? location.pathname.slice(BASE.length) : location.pathname;
  return p.match(/^\/r\/([A-Za-z0-9]{5})$/)?.[1].toUpperCase() ?? '';
};
const nameFromUrl = () => new URLSearchParams(location.search).get('name')?.trim().slice(0, 12) || '';
const storeKey = room => `boardgame:${room}`;

function showHome(message = '') {
  session = state = null;
  document.body.className = 'night';
  document.title = '派對桌遊館';
  $('home').hidden = false;
  $('game').hidden = true;
  $('homeError').textContent = message;
  $('name').value = nameFromUrl() || localStorage.getItem('boardgame:name') || localStorage.getItem('werewolf:name') || '';
  $('code').value = roomFromUrl();
  syncEnterLabel();
}
const syncEnterLabel = () => { $('enterBtn').textContent = $('code').value.trim() ? '加入房間' : '開新房間'; };
$('code').addEventListener('input', syncEnterLabel);

$('enter').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('name').value.trim();
  const code = $('code').value.trim().toUpperCase();
  // 曾加入過這個房間就直接回到原座位
  const old = code && localStorage.getItem(storeKey(code));
  if (old) return enterRoom(code, old);
  $('enterBtn').disabled = true;
  try {
    const r = await api(code ? `/api/rooms/${encodeURIComponent(code)}/join` : '/api/rooms', { body: { name } });
    localStorage.setItem('boardgame:name', name);
    localStorage.setItem(storeKey(r.room), r.token);
    enterRoom(r.room, r.token);
  } catch (err) { $('homeError').textContent = err.message; }
  $('enterBtn').disabled = false;
});

function enterRoom(room, token) {
  session = { room, token };
  history.replaceState(null, '', `${BASE}/r/${room}`);
  cursor = 0;
  target = card = null;
  $('log').replaceChildren();
  follow = true;
  $('home').hidden = true;
  $('game').hidden = false;
  $('room').textContent = room;
  loop(session);
}

function forget(message) {
  localStorage.removeItem(storeKey(session.room));
  history.replaceState(null, '', `${BASE}/`);
  showHome(message);
}

let pollAbort = null;
let pollResuming = false;
let retryWake = null;
async function loop(mine) {
  let fails = 0;
  let immediate = true;
  while (session === mine) {
    if (document.visibilityState === 'hidden' && fails > 0) {
      await new Promise(r => { retryWake = r; });
      retryWake = null;
      if (session !== mine) return;
      fails = 0;
      immediate = true;
    }
    const ac = new AbortController();
    pollAbort = ac;
    const t = setTimeout(() => ac.abort(), 40_000);
    try {
      const wait = immediate || !state ? 0 : 25;
      immediate = false;
      const r = await api(`/api/rooms/${mine.room}/poll?since=${cursor}&wait=${wait}`, { signal: ac.signal });
      clearTimeout(t);
      if (session !== mine) return;
      if (fails) showError('');
      fails = 0;
      cursor = r.cursor;
      state = r.state;
      deadline = state.secondsLeft == null ? null : Date.now() + state.secondsLeft * 1000;
      appendEvents(r.events);
      render();
    } catch (err) {
      clearTimeout(t);
      if (session !== mine) return;
      if (pollResuming) { pollResuming = false; fails = 0; immediate = true; continue; }
      if (err.status === 401 || err.status === 404 || err.status === 410) return forget(err.message);
      if (document.visibilityState === 'hidden') { fails = 1; continue; }
      fails++;
      showError('連線中斷，正在重新連線…');
      await new Promise(r => {
        const w = setTimeout(() => { retryWake = null; r(); }, Math.min(800 * 2 ** (fails - 1), 8_000));
        retryWake = () => { clearTimeout(w); retryWake = null; r(); };
      });
    }
  }
}
const resumeStandalone = () => {
  if (!session || document.visibilityState === 'hidden') return;
  showError('');
  if (retryWake) return retryWake();
  if (pollAbort) { pollResuming = true; pollAbort.abort(); }
};
document.addEventListener('visibilitychange', resumeStandalone);
window.addEventListener('pageshow', resumeStandalone);
window.addEventListener('online', resumeStandalone);

// ---------- 動作 ----------
const showError = t => { $('gameError').textContent = t; };
async function act(body) {
  if (sending) return false;
  sending = true;
  renderActions();
  try {
    await api(`/api/rooms/${session.room}/action`, { body });
    showError('');
    return true;
  } catch (err) { showError(err.message); return false; } finally {
    sending = false;
    if (state) renderActions();
  }
}

$('text').addEventListener('keydown', e => {
  // 注音等輸入法選字時的 Enter 不送出
  if (e.key === 'Enter' && (e.isComposing || e.keyCode === 229)) e.preventDefault();
});
$('say').addEventListener('submit', async e => {
  e.preventDefault();
  const text = $('text').value.trim();
  if (text && await act({ type: 'say', text })) $('text').value = '';
  $('text').focus();
});
$('leave').addEventListener('click', () => {
  if (state?.actions.some(a => a.type === 'leave')) {
    if (confirm('確定離開房間？')) act({ type: 'leave' });
  } else if (confirm('遊戲進行中，離開後你的行動會視為棄權。用同一個連結可以回來。')) showHome();
});

async function copy(btn, text) {
  const label = btn.dataset.label ??= btn.textContent;
  try { await navigator.clipboard.writeText(text); btn.textContent = '已複製'; } catch { prompt('請手動複製', text); }
  setTimeout(() => { btn.textContent = label; }, 1500);
}
$('copyLink').addEventListener('click', e => copy(e.currentTarget, `${location.origin}${BASE}/r/${session.room}`));
document.querySelectorAll('[data-rules]').forEach(b => b.addEventListener('click', async () => {
  try {
    $('rulesText').textContent = (await api(`/api/rules?game=${state?.game ?? ''}`)).rules;
    $('rules').showModal();
  } catch (err) { showError(err.message); $('homeError').textContent = err.message; }
}));

// ---------- 畫面 ----------
// 玩家停在最底時持續跟隨最新訊息；往上翻舊紀錄時不打擾
let follow = true;
let lastTop = 0;
const stick = () => { if (follow) $('log').scrollTop = $('log').scrollHeight; };
$('log').addEventListener('scroll', () => {
  const l = $('log');
  // 新訊息或版面縮放也會觸發 scroll，只有真的往上捲才停止跟隨
  if (l.scrollHeight - l.scrollTop - l.clientHeight < 60) follow = true;
  else if (l.scrollTop < lastTop) follow = false;
  lastTop = l.scrollTop;
});
new ResizeObserver(stick).observe($('log'));

function appendEvents(events) {
  if (!events.length) return;
  const log = $('log');
  for (const e of events) {
    const li = el('li', e.type);
    if (e.type === 'rules') {
      const d = el('details');
      d.append(el('summary', '', '遊戲規則'), el('pre', '', e.text));
      li.append(d);
    } else if (e.type === 'chat') {
      if (e.channel !== 'public') { li.classList.add(e.channel); li.append(el('span', 'chan', e.channel === 'wolf' ? '狼人密談' : '亡者')); }
      li.append(el('span', 'from', `${e.from.seat} 號 ${e.from.name}`), e.text);
    } else {
      if (e.cue) li.classList.add('cue');
      li.append(e.text);
    }
    log.append(li);
  }
  stick();
}

const ROOFS = ['M4 20 22 5 40 20z', 'M4 20 10 8H34L40 20z', 'M4 20V12L40 6V20z'];
function house(p) {
  const targeting = targetAction();
  const can = !!targeting?.targets.includes(p.seat);
  const b = el('button', 'house');
  b.type = 'button';
  b.disabled = !can;
  const lobby = state.phase === 'lobby';
  b.classList.toggle('alive', p.alive || lobby);
  b.classList.toggle('out', !p.alive && !lobby);
  b.classList.toggle('speaking', (state.speaker ?? state.turn ?? null) === p.seat);
  b.classList.toggle('can', can && targeting.type !== 'kick');
  b.classList.toggle('picked', target === p.seat);
  if (can) b.setAttribute('aria-pressed', target === p.seat);
  // 內容皆為固定字串與數字座號，不含玩家輸入
  b.innerHTML = `<svg viewBox="0 0 44 44" aria-hidden="true"><path class="wall" d="${ROOFS[p.seat % 3]}"/><rect class="wall" x="8" y="19" width="28" height="23"/><rect class="window" x="26" y="25" width="7" height="9"/><text class="num" x="16" y="34">${Number(p.seat)}</text></svg>`;
  b.append(el('span', 'who', p.name));
  const notes = [];
  if (p.seat === state.you.seat) notes.push('你');
  if (p.roleName) notes.push(p.roleName);
  if (p.kind === 'agent' && !p.roleName) notes.push('Agent');
  if (p.isHost && !p.roleName) notes.push('房主');
  if (p.spectator) notes.push('觀戰');
  else if (!p.alive && !lobby) notes.push('出局');
  if (p.cards != null && state.phase !== 'over') notes.push(`${p.cards} 張`);
  if (p.coveredCount) notes.push(`蓋 ${p.coveredCount}`);
  if (p.score != null) notes.push(`${p.score} 點`);
  if (p.acted) notes.push('✓');
  if (!p.online) notes.push('離線');
  b.append(el('span', `tag${p.role === 'wolf' ? ' wolf' : ''}`, notes.join('・') || '\u00a0'));
  b.addEventListener('click', () => { target = target === p.seat ? null : p.seat; renderVillage(); renderActions(); });
  return b;
}
const targetAction = () => state.actions.find(a => a.targets);

function renderVillage() {
  const focused = [...$('village').children].indexOf(document.activeElement);
  $('village').replaceChildren(...state.players.map(house));
  if (focused >= 0) $('village').children[focused]?.focus();
}

function renderActions() {
  const box = $('actions');
  box.replaceChildren();
  const button = (text, body, primary) => {
    const b = el('button', primary ? 'primary' : '', text);
    b.type = 'button';
    b.disabled = sending || !body;
    b.addEventListener('click', async () => { if (await act(body)) target = card = null; });
    box.append(b);
  };
  for (const a of state.actions) {
    if (['say', 'leave', 'settings', 'game'].includes(a.type)) continue;
    if (a.type === 'kick' && !target) continue;
    if (a.cards) {
      const ok = a.cards.includes(card);
      const hint = a.type === 'play' ? '輪到你，點選要出的牌' : '沒有牌可出，點選要蓋掉的牌';
      button(ok ? `${a.label} ${cardText(card)}` : hint, ok && { type: a.type, card }, true);
    } else if (a.targets) {
      const ok = a.targets.includes(target) && target !== 0;
      button(ok ? `${a.label} ${target} 號` : `${a.label}…先點選上方的房子`, ok && { type: a.type, target }, a.type !== 'kick');
      if (a.targets.includes(0)) button(a.skipLabel, { type: a.type, target: 0 });
    } else button(a.label, { type: a.type }, a.type === 'start' || a.type === 'done');
  }
  if (state.phase === 'lobby' && !state.actions.some(a => a.type === 'start')) {
    const lack = state.minPlayers - state.players.length;
    box.append(el('span', '', lack > 0 ? `還差 ${lack} 人就能開始` : '等待房主開始遊戲'));
  }
  const say = state.actions.find(a => a.type === 'say');
  $('text').disabled = !say;
  $('send').disabled = !say || sending;
  $('text').placeholder = say ? `${say.label}…` : '現在不能發言';
}

function renderMe() {
  const { you } = state;
  const me = $('me');
  me.replaceChildren();
  if (state.game === 'sevens') {
    if (you.hand) me.append(el('b', '', you.covered.length ? `你蓋了 ${you.coveredPoints} 點` : '你還沒有蓋牌'), `　${you.covered.map(cardText).join(' ')}`);
    else if (state.phase === 'play') me.append('你正在觀戰，下一局就能上場。');
    return;
  }
  if (!you.role) {
    if (state.phase !== 'lobby') me.append('你正在觀戰，下一局就能上場。');
    return;
  }
  me.append(el('b', '', `你是${you.roleName}`), `　${you.alive || state.phase === 'over' ? you.roleDesc : '你已出局，可以在亡者頻道聊天。'}`);
  if (you.checks?.length) me.append(el('div', '', `查驗紀錄：${you.checks.map(c => `${c.seat} 號${c.isWolf ? '狼人' : '好人'}`).join('、')}`));
  if (you.potions) me.append(el('div', '', `解藥${you.potions.antidote ? '還在' : '已用'}，毒藥${you.potions.poison ? '還在' : '已用'}`));
}

function cardFace(tag, c, cls) {
  const n = el(tag, `card ${cls}`, tag === 'button' ? cardText(c) : c.slice(1));
  if ('HD'.includes(c[0])) n.classList.add('red');
  return n;
}

function renderCards() {
  const board = $('board');
  board.hidden = !state.table;
  $('hand').replaceChildren();
  if (!state.table) return;
  board.replaceChildren(...Object.entries(SUITS).map(([s, icon]) => {
    const row = el('div', 'suit');
    const r = state.table[s];
    const lo = r ? RANKS.indexOf(r.low) : 1, hi = r ? RANKS.indexOf(r.high) : 0;
    row.setAttribute('role', 'img');
    row.setAttribute('aria-label', r ? `${icon} 已出 ${r.low} 到 ${r.high}` : `${icon} 還沒出牌`);
    row.append(el('span', 'icon', icon), ...RANKS.map((x, i) => cardFace('span', s + x, i >= lo && i <= hi ? 'down' : 'empty')));
    return row;
  }));
  const usable = state.actions.find(a => a.cards)?.cards || [];
  $('hand').append(...(state.you.hand || []).map(c => {
    const b = cardFace('button', c, usable.includes(c) ? 'usable' : '');
    b.type = 'button';
    b.disabled = !usable.includes(c);
    b.classList.toggle('picked', c === card);
    b.setAttribute('aria-pressed', c === card);
    b.addEventListener('click', () => { card = card === c ? null : c; renderCards(); renderActions(); });
    return b;
  }));
}

function renderGames() {
  const pick = state.actions.find(a => a.type === 'game');
  $('games').replaceChildren(...(pick?.options || [{ id: state.game, name: state.gameName }]).map(o => {
    if (!pick) return el('span', '', `這局玩：${o.name}`);
    const b = el('button', o.id === state.game ? 'on' : '', o.name);
    b.type = 'button';
    b.setAttribute('aria-pressed', o.id === state.game);
    b.addEventListener('click', () => { if (o.id !== state.game) act({ type: 'game', game: o.id }); });
    return b;
  }));
}

function renderLobby() {
  const idle = state.phase === 'lobby' || state.phase === 'over';
  $('lobby').hidden = !idle;
  if (idle) renderGames();
  $('count').textContent = `${state.players.length}／${state.maxPlayers} 人`;
  const form = $('settings');
  $('settingsBox').hidden = !state.actions.some(a => a.type === 'settings');
  if ($('settingsBox').hidden || form.contains(document.activeElement)) return;
  form.replaceChildren(...Object.entries(state.settingInfo).map(([k, { name, min, max }]) => {
    const l = el('label', '', name);
    const i = el('input');
    Object.assign(i, { type: 'number', name: k, value: state.settings[k], min, max });
    i.addEventListener('change', async () => {
      // 被拒絕時還原成目前的設定值
      if (!await act({ type: 'settings', settings: { [k]: Number(i.value) } })) i.value = state.settings[k];
    });
    l.append(i);
    return l;
  }));
}

function render() {
  if (!targetAction()?.targets.includes(target)) target = null;
  if (!state.actions.some(a => a.cards?.includes(card))) card = null;
  // 獵人開槍可能在清晨或傍晚，沿用前一個場景
  if (state.game === 'sevens') document.body.className = 'felt';
  else if (state.phase !== 'hunter') document.body.className = DAY_PHASES.includes(state.phase) || (state.phase === 'over' && state.winner === 'village') ? 'day' : 'night';
  const n = state.day && !['over', 'lobby', 'hunter'].includes(state.phase) ? `第 ${state.day} ${document.body.className === 'day' ? '天' : '夜'} ` : '';
  $('phase').textContent = n + state.phaseName;
  renderVillage();
  renderMe();
  renderCards();
  renderLobby();
  renderActions();
  tick();
  // 等你決定時，用分頁標題提醒
  const waiting = state.phase !== 'lobby' && state.phase !== 'over' && state.actions.some(a => a.type !== 'say');
  document.title = waiting ? `● 輪到你了｜${state.gameName}` : state.gameName;
  const key = `${state.day}${state.phase}${state.speaker}${state.turn}`;
  if (key !== turnKey) {
    turnKey = key;
    showError('');
    if (state.speaker === state.you.seat) $('text').focus();
  }
}

function tick() {
  const left = deadline ? Math.max(0, Math.ceil((deadline - Date.now()) / 1000)) : null;
  $('clock').textContent = left == null ? '' : `${left} 秒`;
  $('clock').classList.toggle('low', left != null && left <= 10);
}
setInterval(tick, 500);

const saved = localStorage.getItem(storeKey(roomFromUrl()));
if (saved) enterRoom(roomFromUrl(), saved); else showHome();
