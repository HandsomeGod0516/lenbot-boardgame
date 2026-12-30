import { randomInt } from 'node:crypto';
import { Game, GameError, label } from './base.js';

const SUITS = { S: '♠', H: '♥', D: '♦', C: '♣' };
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const MIN = 3, MAX = 8;

// 牌以「花色＋點數」表示，例如 S7、H10、DK
const points = card => RANKS.indexOf(card.slice(1)) + 1;
const show = card => SUITS[card[0]] + card.slice(1);
const total = cards => cards.reduce((s, c) => s + points(c), 0);
const order = card => 'SHDC'.indexOf(card[0]) * 100 + points(card);

function rules() {
  return `【目標】
手牌全部出完或蓋完後，蓋牌點數總和最低的人獲勝，同分並列。

【準備】
${MIN} 到 ${MAX} 人，用一副 52 張牌（無鬼牌）平均發完。除不盡時，有些人會多一張。

【流程】
1. 拿到 ♠7 的人先出，而且必須出 ♠7，之後依座號輪流。
2. 可以出任何花色的 7，或接在同花色已出牌的兩端。例如桌上有 ♠7，就能接 ♠6 或 ♠8。
3. 有牌可出就一定要出，不能故意蓋牌。
4. 沒有牌可出時，必須選一張手牌蓋住。大家看得到你蓋了幾張，看不到是什麼牌。
5. 蓋掉的牌不會回到桌上，所以後面的牌可能永遠接不上。

【計分】
A 是 1 點，2 到 10 照數字，J 是 11、Q 是 12、K 是 13。

【補充】
每次輪到你都有時限。逾時會自動出第一張能出的牌，沒有牌可出則自動蓋點數最小的牌。
整局都可以公開聊天。所有蓋牌在結束時公開。`;
}

export class Sevens extends Game {
  static info = {
    id: 'sevens', name: '排七', minPlayers: MIN, maxPlayers: MAX,
    phases: { play: '出牌' },
    settings: { maxPlayers: ['人數上限', MIN, MAX, MAX], turnSec: ['每次出牌秒數', 5, 180, 45] },
    rules,
  };

  start() {
    const deck = Object.keys(SUITS).flatMap(s => RANKS.map(r => s + r));
    for (let i = deck.length - 1; i > 0; i--) { const j = randomInt(i + 1); [deck[i], deck[j]] = [deck[j], deck[i]]; }
    const n = this.players.length;
    this.hands = new Map(this.players.map(p => [p, []]));
    this.covered = new Map(this.players.map(p => [p, []]));
    this.table = { S: null, H: null, D: null, C: null }; // 花色 -> [最小點, 最大點]
    const first = randomInt(n); // 多出來的牌從隨機座位開始發
    deck.forEach((c, i) => this.hands.get(this.players[(first + i) % n]).push(c));
    for (const p of this.players) {
      p.alive = true;
      const hand = this.hands.get(p).sort((a, b) => order(a) - order(b));
      this.tell(p, `你是 ${p.seat} 號，手牌 ${hand.length} 張：${hand.map(show).join(' ')}`);
    }
    this.begin(this.players.find(p => this.hands.get(p).includes('S7')));
  }

  begin(p) {
    this.turn = p;
    this.enter('play', this.settings.turnSec, () => {
      const cards = this.playable(p);
      if (cards.length) this.play(p, cards[0], '逾時，自動');
      else this.cover(p, this.hands.get(p).reduce((a, b) => points(b) < points(a) ? b : a), '逾時，自動');
    });
  }

  playable(p) {
    const hand = this.hands.get(p) || [];
    if (Object.values(this.table).every(x => !x)) return hand.filter(c => c === 'S7');
    return hand.filter(c => {
      const row = this.table[c[0]], v = points(c);
      return row ? v === row[0] - 1 || v === row[1] + 1 : v === 7;
    });
  }

  play(p, card, note = '') {
    this.take(p, card);
    const v = points(card), row = this.table[card[0]];
    this.table[card[0]] = row ? [Math.min(row[0], v), Math.max(row[1], v)] : [v, v];
    this.announce(`${label(p)} ${note}出 ${show(card)}`);
    this.next(p);
  }

  cover(p, card, note = '') {
    this.take(p, card);
    this.covered.get(p).push(card);
    this.announce(`${label(p)} ${note}蓋了一張牌（共 ${this.covered.get(p).length} 張）`);
    this.tell(p, `你蓋了 ${show(card)}，目前共 ${total(this.covered.get(p))} 點`);
    this.next(p);
  }

  take(p, card) { this.hands.set(p, this.hands.get(p).filter(c => c !== card)); }

  next(p) {
    const ring = this.alive.sort((a, b) => a.seat - b.seat);
    const i = ring.indexOf(p);
    const q = [...ring.slice(i + 1), ...ring.slice(0, i + 1)].find(x => this.hands.get(x).length);
    if (q) return this.begin(q);
    this.turn = null;
    const rank = ring.map(x => ({ x, cards: this.covered.get(x), score: total(this.covered.get(x)) })).sort((a, b) => a.score - b.score);
    this.winners = rank.filter(r => r.score === rank[0].score).map(r => r.x.seat);
    this.announce(`遊戲結束，${rank.filter(r => r.score === rank[0].score).map(r => label(r.x)).join('、')} 獲勝！`, { cue: 'end' });
    this.announce(`結算：${rank.map(r => `${label(r.x)} ${r.score} 點${r.cards.length ? `（${r.cards.map(show).join(' ')}）` : '（沒有蓋牌）'}`).join('，')}`);
    this.enter('over', null);
  }

  sayChannel() { return 'public'; }

  actionsFor(p) {
    if (p !== this.turn) return [];
    const cards = this.playable(p);
    return [cards.length ? { type: 'play', label: '出', cards } : { type: 'cover', label: '蓋', cards: this.hands.get(p) }];
  }

  act(p, action, { card }) {
    if (!action.cards.includes(card)) throw new GameError(`不能選這張牌，可選：${action.cards.join(', ')}`);
    if (action.type === 'play') this.play(p, card); else this.cover(p, card);
  }

  view(p) {
    const over = this.phase === 'over';
    const mine = this.covered.get(p);
    return {
      turn: this.turn?.seat ?? null,
      winner: over ? this.winners : null,
      table: Object.fromEntries(Object.entries(this.table).map(([s, r]) => [s, r && { low: RANKS[r[0] - 1], high: RANKS[r[1] - 1] }])),
      you: mine ? { hand: this.hands.get(p), covered: mine, coveredPoints: total(mine) } : {},
      player: x => {
        const c = this.covered.get(x);
        return c ? { cards: this.hands.get(x).length, coveredCount: c.length, ...(over && { covered: c, score: total(c) }) } : {};
      },
    };
  }
}
