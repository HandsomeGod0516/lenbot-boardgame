import { randomInt } from 'node:crypto';
import { Game, GameError, label, pickSeat } from './base.js';
import { MIN_PLAYERS, MAX_PLAYERS, ROLES, maxWolves, rolesFor, roleSummary, rulesText } from './werewolf-rules.js';

const shuffle = a => {
  for (let i = a.length - 1; i > 0; i--) { const j = randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};

export class Werewolf extends Game {
  static info = {
    id: 'werewolf', name: '狼人殺', minPlayers: MIN_PLAYERS, maxPlayers: MAX_PLAYERS,
    phases: {
      night: '夜晚', witch: '女巫行動', hunter: '獵人開槍', speech: '輪流發言',
      discuss: '自由討論', vote: '投票', lastwords: '遺言',
    },
    // 名稱、最小、最大、預設
    settings: {
      maxPlayers: ['人數上限', MIN_PLAYERS, MAX_PLAYERS, 12],
      wolfCount: ['狼人數，0 為自動', 0, maxWolves(MAX_PLAYERS), 0],
      nightSec: ['夜晚秒數', 15, 300, 60],
      witchSec: ['女巫／獵人', 15, 120, 30],
      speechSec: ['每人發言', 15, 300, 90],
      discussSec: ['自由討論', 0, 600, 60],
      voteSec: ['投票', 15, 180, 45],
    },
    rules: rulesText,
  };

  aliveRole(role) { return this.alive.filter(p => p.role === role); }

  check() {
    const n = this.players.length;
    const { wolfCount } = this.settings;
    if (wolfCount > maxWolves(n)) throw new GameError(`${n} 人最多只能有 ${maxWolves(n)} 隻狼，請調整狼人數`);
  }

  start() {
    const n = this.players.length;
    const { wolfCount } = this.settings;
    const roles = shuffle(rolesFor(n, wolfCount));
    this.players.forEach((p, i) => Object.assign(p, { role: roles[i], alive: true, revealed: false, checks: [] }));
    Object.assign(this, { day: 0, winner: null, antidote: true, poison: true });
    this.announce(`本局配置：${roleSummary(n, wolfCount)}`);
    for (const p of this.players) {
      let t = `你是 ${p.seat} 號，身分是【${ROLES[p.role].name}】。${ROLES[p.role].desc}`;
      if (p.role === 'wolf') {
        const mates = this.aliveRole('wolf').filter(x => x !== p).map(label);
        t += mates.length ? `狼隊友：${mates.join('、')}` : '你是唯一的狼人。';
      }
      this.tell(p, t);
    }
    this.startNight();
  }

  startNight() {
    this.day++;
    Object.assign(this, { picks: new Map(), seerDone: false, victim: null, saved: false, poisoned: null });
    this.announce(`第 ${this.day} 夜，天黑請閉眼。狼人與預言家請行動。`, { cue: 'night' });
    this.enter('night', this.settings.nightSec, () => this.resolveNight());
  }

  checkNight() {
    const picks = this.aliveRole('wolf').map(w => this.picks.get(w));
    const agreed = picks.every(x => x !== undefined && x === picks[0]);
    if (agreed && (this.seerDone || !this.aliveRole('seer').length)) this.resolveNight();
  }

  resolveNight() {
    const { top } = tally([...this.picks.values()]);
    this.victim = top.length ? this.bySeat(top[randomInt(top.length)]) : null;
    this.emit(this.aliveRole('wolf'), 'private', this.victim ? `狼隊今晚的目標：${label(this.victim)}` : '狼隊今晚沒有出手');
    const [witch] = this.aliveRole('witch');
    this.announce('女巫請行動。');
    if (witch && (this.antidote || this.poison)) {
      if (this.antidote) this.tell(witch, this.victim ? `今晚被殺的是 ${label(this.victim)}` : '今晚沒有人被殺');
      this.enter('witch', this.settings.witchSec, () => this.dawn());
    } else {
      // 女巫已無法行動時仍停留一段隨機時間，避免洩漏她的狀態
      this.enter('witch', this.settings.witchSec * (0.15 + randomInt(100) / 400), () => this.dawn());
    }
  }

  dawn() {
    const dead = new Set();
    if (this.victim && !this.saved) dead.add(this.victim);
    if (this.poisoned) dead.add(this.poisoned);
    const list = [...dead].sort((a, b) => a.seat - b.seat);
    for (const p of list) p.alive = false;
    this.announce(list.length
      ? `天亮了，昨晚出局的是 ${list.map(label).join('、')}`
      : '天亮了，昨晚是平安夜，沒有人出局', { cue: 'day' });
    const hunter = list.find(p => p.role === 'hunter' && p !== this.poisoned);
    this.afterDeath(hunter, () => this.startDay(list[0]));
  }

  // 獵人先開槍，再判定勝負
  afterDeath(hunter, next) {
    const settle = () => {
      const w = this.checkWinner();
      if (w) this.end(w); else next();
    };
    if (!hunter) return settle();
    hunter.revealed = true;
    this.shooter = hunter;
    this.afterShot = settle;
    this.announce(`${label(hunter)} 是獵人，可以開槍帶走一人`);
    this.enter('hunter', this.settings.witchSec, () => this.shoot(0));
  }

  shoot(seat) {
    const hunter = this.shooter;
    this.shooter = null;
    if (seat) {
      const t = this.bySeat(seat);
      t.alive = false;
      this.announce(`${label(hunter)} 開槍帶走了 ${label(t)}`);
    } else this.announce(`${label(hunter)} 沒有開槍`);
    this.afterShot();
  }

  checkWinner() {
    const wolves = this.aliveRole('wolf').length;
    if (!wolves) return 'village';
    return wolves >= this.alive.length - wolves ? 'wolf' : null;
  }

  startDay(firstDead) {
    // 從死者的下一號開始發言；平安夜則隨機
    const seats = this.alive.map(p => p.seat);
    const from = firstDead ? seats.findIndex(s => s > firstDead.seat) : randomInt(seats.length);
    const i = Math.max(0, from);
    this.queue = [...seats.slice(i), ...seats.slice(0, i)];
    this.announce(`第 ${this.day} 天發言順序：${this.queue.map(s => `${s} 號`).join(' → ')}`);
    this.nextSpeaker();
  }

  nextSpeaker() {
    const seat = this.queue.shift();
    if (seat === undefined) return this.startDiscuss();
    this.speaker = this.bySeat(seat);
    this.announce(`輪到 ${label(this.speaker)} 發言`);
    this.enter('speech', this.settings.speechSec, () => this.nextSpeaker());
  }

  startDiscuss() {
    this.speaker = null;
    if (!this.settings.discussSec) return this.startVote();
    this.ready = new Set();
    this.announce('自由討論開始，準備好就可以提前進入投票');
    this.enter('discuss', this.settings.discussSec, () => this.startVote());
  }

  startVote() {
    this.votes = new Map();
    this.announce('開始投票，請選出你認為的狼人');
    this.enter('vote', this.settings.voteSec, () => this.resolveVote());
  }

  resolveVote() {
    const lines = this.alive.map(p => {
      const v = this.votes.get(p);
      return `${p.seat} 號 → ${v ? `${v} 號` : '棄票'}`;
    });
    const votes = Object.fromEntries(this.alive.map(p => [p.seat, this.votes.get(p) || 0]));
    this.announce(`投票結果：${lines.join('，')}`, { votes });
    const { top } = tally([...this.votes.values()]);
    if (top.length !== 1) {
      this.announce(top.length ? `${top.map(s => `${s} 號`).join('、')} 同票，今天無人出局` : '全員棄票，今天無人出局');
      return this.startNight();
    }
    const out = this.bySeat(top[0]);
    out.alive = false;
    this.announce(`${label(out)} 被投票出局`);
    if (out.role !== 'hunter') {
      const w = this.checkWinner();
      if (w) return this.end(w);
    }
    this.speaker = out;
    this.announce(`請 ${label(out)} 留下遺言`);
    this.enter('lastwords', this.settings.speechSec, () => this.endLastWords());
  }

  endLastWords() {
    const out = this.speaker;
    this.speaker = null;
    this.afterDeath(out.role === 'hunter' ? out : null, () => this.startNight());
  }

  end(winner) {
    this.winner = winner;
    this.speaker = null;
    this.announce(`遊戲結束，${winner === 'wolf' ? '狼人' : '好人'}陣營獲勝！`, { cue: winner });
    this.announce(`身分公開：${this.players.filter(p => p.role).map(p => `${label(p)}＝${ROLES[p.role].name}`).join('，')}`);
    this.enter('over', null);
  }

  // ---------- 行動 ----------
  sayChannel(p) {
    if (this.speaker === p) return 'public';
    if (!p.alive) return 'dead';
    if (this.phase === 'discuss') return 'public';
    if (this.phase === 'night' && p.role === 'wolf') return 'wolf';
    return null;
  }

  listeners(channel) {
    if (channel === 'wolf') return this.aliveRole('wolf');
    if (channel === 'dead') return this.players.filter(x => !x.alive);
    return this.players;
  }

  actionsFor(p) {
    const out = [];
    const others = this.alive.filter(x => x !== p).map(x => x.seat);
    const add = (type, text, extra) => out.push({ type, label: text, ...extra });
    if (p === this.speaker) add('done', '結束發言');
    if (this.phase === 'hunter' && p === this.shooter) add('shoot', '開槍', { targets: [0, ...others], skipLabel: '不開槍' });
    if (!p.alive) return out;
    if (this.phase === 'night') {
      if (p.role === 'wolf') add('kill', '擊殺', { targets: [0, ...this.alive.map(x => x.seat)], skipLabel: '今晚不殺' });
      if (p.role === 'seer' && !this.seerDone) add('check', '查驗', { targets: others });
    }
    if (this.phase === 'witch' && p.role === 'witch' && (this.antidote || this.poison)) {
      if (this.antidote && this.victim && (this.victim !== p || this.day === 1)) add('save', `用解藥救 ${this.victim.seat} 號`);
      if (this.poison) add('poison', '用毒藥毒', { targets: others });
      add('skip', '不使用藥水');
    }
    if (this.phase === 'discuss' && !this.ready.has(p)) add('done', '準備投票');
    if (this.phase === 'vote' && !this.votes.has(p)) add('vote', '投給', { targets: [0, ...others], skipLabel: '棄票' });
    return out;
  }

  act(p, action, { target }) {
    const { type } = action;
    let seat;
    if (action.targets) seat = pickSeat(action, target);
    switch (type) {
      case 'kill': {
        this.picks.set(p, seat);
        this.emit(this.aliveRole('wolf'), 'private', `${label(p)} 選擇${seat ? `擊殺 ${label(this.bySeat(seat))}` : '今晚不殺'}`);
        return this.checkNight();
      }
      case 'check': {
        const t = this.bySeat(seat);
        const isWolf = t.role === 'wolf';
        this.seerDone = true;
        p.checks.push({ day: this.day, seat, isWolf });
        this.tell(p, `查驗結果：${label(t)} 是${isWolf ? '狼人' : '好人'}`);
        return this.checkNight();
      }
      case 'save': this.antidote = false; this.saved = true; this.tell(p, `你救了 ${label(this.victim)}`); return this.dawn();
      case 'poison': this.poison = false; this.poisoned = this.bySeat(seat); this.tell(p, `你毒了 ${label(this.poisoned)}`); return this.dawn();
      case 'skip': this.tell(p, '你今晚沒有使用藥水'); return this.dawn();
      case 'shoot': return this.shoot(seat);
      case 'vote': {
        this.votes.set(p, seat);
        this.tell(p, seat ? `你投給了 ${label(this.bySeat(seat))}` : '你選擇棄票');
        this.touch();
        if (this.alive.every(x => this.votes.has(x))) this.resolveVote();
        return;
      }
      case 'done': {
        if (this.phase === 'speech') return this.nextSpeaker();
        if (this.phase === 'lastwords') return this.endLastWords();
        this.ready.add(p);
        this.touch();
        if (this.alive.every(x => this.ready.has(x))) this.startVote();
      }
    }
  }

  // ---------- 視角 ----------
  view(p) {
    const over = this.phase === 'over';
    const sees = x => x === p || over || x.revealed || (p.role === 'wolf' && x.role === 'wolf');
    const acted = x => this.phase === 'vote' ? this.votes.has(x) : this.phase === 'discuss' ? this.ready.has(x) : undefined;
    const you = { role: p.role, roleName: ROLES[p.role]?.name ?? null, roleDesc: ROLES[p.role]?.desc ?? null };
    if (p.role === 'seer') you.checks = p.checks;
    // 狼隊目前各自選的目標：{ 座號: 目標 }
    if (p.role === 'wolf' && p.alive && this.phase === 'night') {
      you.wolfPicks = Object.fromEntries([...this.picks].map(([w, t]) => [w.seat, t]));
    }
    if (p.role === 'witch') {
      you.potions = { antidote: this.antidote, poison: this.poison };
      if (this.phase === 'witch' && p.alive && this.antidote) you.tonightVictim = this.victim?.seat ?? null;
    }
    return {
      day: this.day, speaker: this.speaker?.seat ?? null, winner: over ? this.winner : null, you,
      player: x => ({
        acted: acted(x),
        role: x.role && sees(x) ? x.role : null, roleName: x.role && sees(x) ? ROLES[x.role].name : null,
      }),
    };
  }
}

function tally(seats) {
  const count = new Map();
  for (const s of seats) if (s) count.set(s, (count.get(s) || 0) + 1);
  const max = Math.max(0, ...count.values());
  return { top: [...count].filter(([, c]) => c === max).map(([s]) => s) };
}
