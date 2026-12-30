import { randomBytes } from 'node:crypto';
import { GameError, pickSeat } from './games/base.js';
import { Werewolf } from './games/werewolf.js';
import { Sevens } from './games/sevens.js';

// 新增遊戲：寫一個 Game 子類別並加進這裡
export const GAMES = Object.fromEntries([Werewolf, Sevens].map(G => [G.info.id, G]));

const INBOX_MAX = 2000;
const ONLINE_MS = 40_000;
const TEXT_MAX = 500;

export class Room {
  constructor(code, settings = {}) {
    this.code = code;
    this.gameId = 'werewolf';
    // 每個遊戲各記一份設定，切換後不會互相蓋掉
    this.config = Object.fromEntries(Object.values(GAMES).map(G => [G.info.id,
      Object.fromEntries(Object.entries(G.info.settings).map(([k, [, , , v]]) => [k, settings[k] ?? v]))]));
    this.game = null; // 進行中或剛結束的那一局
    this.players = [];
    this.phase = 'lobby';
    this.deadline = null;
    this.timer = null;
    this.touched = Date.now();
  }

  get info() { return GAMES[this.gameId].info; }
  get settings() { return this.config[this.gameId]; }
  rules() { return `《${this.info.name}》規則\n\n${this.info.rules()}`; }

  // ---------- 玩家 ----------
  join(name, kind) {
    name = String(name ?? '').replace(/[\p{C}\s]+/gu, ' ').trim();
    if (!name || [...name].length > 12) throw new GameError('名字需為 1 到 12 個字');
    if (this.players.some(p => p.name === name)) throw new GameError('這個名字已經有人用了', 409);
    if (this.players.length >= this.settings.maxPlayers) throw new GameError(`房間已滿（${this.settings.maxPlayers} 人）`, 409);
    const p = {
      token: randomBytes(24).toString('base64url'),
      name, kind: kind === 'agent' ? 'agent' : 'human',
      seat: Math.max(0, ...this.players.map(x => x.seat)) + 1,
      role: null, alive: false, revealed: false,
      rev: 0, inbox: [], waiters: [], lastSeen: Date.now(), sayTimes: [],
    };
    this.players.push(p);
    if (!this.host) this.host = p;
    this.emit([p], 'rules', this.rules());
    this.announce(`${p.name} 加入了房間${this.inGame ? '（觀戰，下一局上場）' : ''}`);
    return p;
  }

  remove(p, text) {
    this.players = this.players.filter(x => x !== p);
    if (this.phase === 'lobby') this.reseat();
    if (this.host === p) this.host = this.players.find(x => x.kind === 'human') || this.players[0] || null;
    this.wake(p);
    this.announce(text);
  }

  reseat() { this.players.forEach((p, i) => { p.seat = i + 1; }); }
  get inGame() { return this.phase !== 'lobby' && this.phase !== 'over'; }
  bySeat(seat) { return this.players.find(p => p.seat === seat); }
  online(p) { return p.waiters.length > 0 || Date.now() - p.lastSeen < ONLINE_MS; }
  // 房主離線時任何人都能代行，避免房間卡死
  canHost(p) { return p === this.host || !this.host || !this.online(this.host); }

  // ---------- 事件：每位玩家有自己的收件匣，看不到的事件連編號都不會變 ----------
  emit(to, type, text, extra = {}) {
    const time = Date.now();
    for (const p of to) {
      p.inbox.push({ rev: ++p.rev, time, type, text, ...extra });
      if (p.inbox.length > INBOX_MAX) p.inbox.shift();
      this.wake(p);
    }
  }
  announce(text, extra) { this.emit(this.players, 'system', text, extra); }
  tell(p, text, extra) { this.emit([p], 'private', text, extra); }
  touch(to = this.players) { for (const p of to) { p.rev++; this.wake(p); } }
  wake(p) { for (const w of p.waiters.splice(0)) w(); }

  // ---------- 流程 ----------
  enter(phase, sec, onTimeout) {
    clearTimeout(this.timer);
    this.phase = phase;
    this.deadline = sec == null ? null : Date.now() + sec * 1000;
    this.timer = sec == null ? null : setTimeout(onTimeout, sec * 1000);
    this.touch();
  }

  start() {
    const { minPlayers, name } = this.info;
    if (this.players.length < minPlayers) throw new GameError(`至少需要 ${minPlayers} 人才能開始`);
    this.reseat();
    const game = new GAMES[this.gameId](this);
    game.check();
    this.announce(`《${name}》開始，共 ${this.players.length} 人`, { cue: 'start' });
    this.game = game;
    game.start();
  }

  chooseGame(id) {
    if (!Object.hasOwn(GAMES, id)) throw new GameError(`沒有這個遊戲，可選：${Object.keys(GAMES).join(', ')}`);
    if (id === this.gameId) return;
    const { name, maxPlayers } = GAMES[id].info;
    if (this.players.length > maxPlayers) throw new GameError(`${name}最多 ${maxPlayers} 人，目前有 ${this.players.length} 人`);
    this.gameId = id;
    this.settings.maxPlayers = Math.max(this.settings.maxPlayers, this.players.length);
    this.game = null;
    this.phase = 'lobby';
    for (const p of this.players) Object.assign(p, { role: null, alive: false, revealed: false });
    this.reseat();
    this.announce(`房主把遊戲換成《${name}》`, { cue: 'game' });
    this.emit(this.players, 'rules', this.rules());
  }

  dispose() { clearTimeout(this.timer); for (const p of this.players) this.wake(p); }

  // ---------- 行動：actionsFor 是唯一的權限來源，UI、Agent、驗證都用它 ----------
  actionsFor(p) {
    const out = [];
    const add = (type, text, extra) => out.push({ type, label: text, ...extra });
    const channel = this.inGame ? this.game.sayChannel(p) : 'public';
    if (channel) add('say', { public: '公開發言', dead: '亡者頻道', wolf: '狼人密談' }[channel], { channel, maxLength: TEXT_MAX });
    if (this.inGame) return [...out, ...this.game.actionsFor(p)];
    if (this.canHost(p)) {
      if (this.players.length >= this.info.minPlayers) add('start', this.phase === 'over' ? '再來一局' : '開始遊戲');
      add('game', '選擇遊戲', { options: Object.values(GAMES).map(G => ({ id: G.info.id, name: G.info.name })) });
      add('settings', '調整設定');
      const targets = this.players.filter(x => x !== p).map(x => x.seat);
      if (targets.length) add('kick', '移出房間', { targets });
    }
    add('leave', '離開房間');
    return out;
  }

  act(p, input = {}) {
    const action = this.actionsFor(p).find(a => a.type === input.type);
    if (!action) throw new GameError('現在不能做這個動作', 409);
    switch (action.type) {
      case 'say': return this.say(p, action.channel, input.text);
      case 'start': return this.start();
      case 'game': return this.chooseGame(String(input.game));
      case 'settings': return this.configure(input.settings);
      case 'leave': return this.remove(p, `${p.name} 離開了房間`);
      case 'kick': { const t = this.bySeat(pickSeat(action, input.target)); return this.remove(t, `${t.name} 被移出房間`); }
      default: return this.game.act(p, action, input);
    }
  }

  say(p, channel, text) {
    text = String(text ?? '').trim();
    if (!text) throw new GameError('訊息不能是空的');
    if (text.length > TEXT_MAX) throw new GameError(`訊息最多 ${TEXT_MAX} 字`);
    const now = Date.now();
    p.sayTimes = p.sayTimes.filter(t => now - t < 10_000);
    if (p.sayTimes.length >= 8) throw new GameError('說話太快了，請稍等幾秒', 429);
    p.sayTimes.push(now);
    const to = this.inGame ? this.game.listeners(channel) : this.players;
    this.emit(to, 'chat', text, { channel, from: { seat: p.seat, name: p.name, kind: p.kind } });
  }

  configure(s) {
    const next = {};
    for (const [k, [name, min, max]] of Object.entries(this.info.settings)) {
      if (s?.[k] === undefined) continue;
      const v = Number(s[k]);
      if (!Number.isInteger(v) || v < min || v > max) throw new GameError(`${name}：需為 ${min} 到 ${max} 的整數`);
      next[k] = v;
    }
    if (next.maxPlayers < this.players.length) throw new GameError(`房內已有 ${this.players.length} 人，人數上限不能更少`);
    const changed = ['maxPlayers', 'wolfCount'].some(k => k in next && next[k] !== this.settings[k]);
    Object.assign(this.settings, next);
    const { maxPlayers, wolfCount } = this.settings;
    if (changed) this.announce(`房主調整設定：人數上限 ${maxPlayers} 人${wolfCount === undefined ? '' : wolfCount ? `，狼人 ${wolfCount} 隻` : '，狼人數自動'}`);
    this.touch();
  }

  // ---------- 視角：房間共通欄位，加上遊戲自己的欄位 ----------
  view(p) {
    const { you, player, ...rest } = this.game?.view(p) ?? {};
    const { id, name, phases, minPlayers, settings } = this.info;
    return {
      room: this.code, game: id, gameName: name,
      phase: this.phase, phaseName: { lobby: '等待開始', over: '遊戲結束', ...phases }[this.phase],
      secondsLeft: this.deadline ? Math.max(0, Math.ceil((this.deadline - Date.now()) / 1000)) : null,
      ...rest,
      you: { seat: p.seat, name: p.name, alive: p.alive, isHost: p === this.host, ...you },
      players: this.players.map(x => ({
        seat: x.seat, name: x.name, kind: x.kind, alive: x.alive, online: this.online(x), isHost: x === this.host,
        spectator: this.inGame && !this.game.joined.has(x), ...player?.(x),
      })),
      actions: this.actionsFor(p), settings: this.settings,
      settingInfo: Object.fromEntries(Object.entries(settings).map(([k, [label, min, max]]) => [k, { name: label, min, max }])),
      minPlayers, maxPlayers: this.settings.maxPlayers,
    };
  }

  snapshot(p, since) {
    return { cursor: p.rev, state: this.view(p), events: p.inbox.filter(e => e.rev > since) };
  }

  // 有新東西就立刻回，否則最多等 waitMs
  async poll(p, since, waitMs, signal) {
    p.lastSeen = this.touched = Date.now();
    if (p.rev <= since && waitMs > 0) {
      await new Promise(resolve => {
        const done = () => { clearTimeout(t); p.waiters = p.waiters.filter(w => w !== done); resolve(); };
        const t = setTimeout(done, waitMs);
        signal?.addEventListener('abort', done, { once: true });
        p.waiters.push(done);
        if (p.waiters.length > 5) p.waiters[0]();
      });
      p.lastSeen = Date.now();
    }
    if (!this.players.includes(p)) throw new GameError('你已不在這個房間', 401);
    return this.snapshot(p, since);
  }
}
