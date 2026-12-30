import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Werewolf } from '../games/werewolf.js';
import { Room as BaseRoom } from '../room.js';
import { maxWolves, rolesFor } from '../games/werewolf-rules.js';
import { createBoardgameStore, renderAgentGuide } from '../store.js';

// 測試失敗時也要停掉計時器，否則測試程序不會結束
const rooms = [];
class Room extends BaseRoom { constructor(...a) { super(...a); rooms.push(this); } }
afterEach(() => { for (const r of rooms.splice(0)) r.dispose(); });

function setup(roles) {
  const r = new Room('TEST1');
  roles.forEach((_, i) => r.join(`P${i + 1}`));
  const { startNight } = Werewolf.prototype;
  Werewolf.prototype.startNight = () => {}; // 發牌後先停住，換成固定身分
  r.start();
  Werewolf.prototype.startNight = startNight;
  roles.forEach((role, i) => { r.players[i].role = role; });
  r.game.startNight();
  return { r, p: [null, ...r.players], act: (seat, type, target) => r.act(r.players[seat - 1], { type, target }) };
}
const talkAll = ({ r }) => {
  while (r.phase === 'speech') r.act(r.game.speaker, { type: 'done' });
  if (r.phase === 'discuss') for (const p of [...r.game.alive]) r.act(p, { type: 'done' });
};
const texts = p => p.inbox.map(e => e.text).join('\n');
const SEVEN = ['wolf', 'wolf', 'seer', 'witch', 'hunter', 'villager', 'villager'];

test('各人數配置長度正確', () => {
  for (let n = 4; n <= 18; n++) {
    assert.equal(rolesFor(n).length, n);
    for (let w = 0; w <= maxWolves(n); w++) {
      const roles = rolesFor(n, w);
      const wolves = roles.filter(r => r === 'wolf').length;
      assert.equal(roles.length, n);
      assert.ok(wolves >= 1 && wolves < n - wolves);
      if (w) assert.equal(wolves, w);
    }
  }
});

test('房主可調人數上限與狼人數', () => {
  const r = new Room('TEST3');
  const host = r.join('A');
  const set = settings => r.act(host, { type: 'settings', settings });
  for (const n of 'BCDE') r.join(n);
  assert.throws(() => set({ maxPlayers: 4 }), /已有 5 人/);
  assert.throws(() => set({ maxPlayers: 19 }));
  assert.throws(() => r.act(r.players[1], { type: 'settings', settings: { maxPlayers: 9 } }));
  set({ maxPlayers: 5, wolfCount: 3 });
  assert.throws(() => r.join('F'), /已滿/);
  assert.throws(() => r.act(host, { type: 'start' }), /最多只能有 2 隻狼/);
  set({ wolfCount: 2 });
  r.act(host, { type: 'start' });
  assert.equal(r.game.aliveRole('wolf').length, 2);
});

test('資訊隔離：狼人密談、查驗、身分不外洩，且不改變他人 cursor', () => {
  const g = setup(SEVEN); const { r, p, act } = g;
  const before = p[6].rev;
  r.act(p[1], { type: 'say', text: '殺六號' });
  act(1, 'kill', 6);
  act(3, 'check', 1);
  assert.equal(p[6].rev, before);
  assert.match(texts(p[2]), /殺六號/);
  assert.doesNotMatch(texts(p[6]), /殺六號|查驗結果/);
  assert.match(texts(p[3]), /1 號 P1 是狼人/);
  assert.deepEqual(r.view(p[6]).players.filter(x => x.role).map(x => x.seat), [6]);
  assert.deepEqual(r.view(p[1]).players.filter(x => x.role).map(x => x.seat), [1, 2]);
  assert.throws(() => r.act(p[6], { type: 'say', text: 'hi' }));
  assert.throws(() => act(6, 'kill', 1));
});

test('解藥救人為平安夜，亡者發言只有亡者看得到', () => {
  const g = setup(SEVEN); const { r, p, act } = g;
  act(1, 'kill', 6); act(2, 'kill', 6); act(3, 'check', 6);
  assert.equal(r.view(p[4]).you.tonightVictim, 6);
  assert.equal('tonightVictim' in r.view(p[6]).you, false);
  act(4, 'save');
  assert.equal(r.game.alive.length, 7);
  talkAll(g);
  assert.equal(r.phase, 'vote');
  assert.throws(() => r.act(p[1], { type: 'vote', target: null }));
  for (let i = 1; i <= 7; i++) act(i, 'vote', i === 7 ? 6 : 7);
  assert.equal(r.phase, 'lastwords');
  act(7, 'done');
  r.act(p[7], { type: 'say', text: '我在天上' });
  assert.doesNotMatch(texts(p[1]), /我在天上/);
  // 第二夜：解藥已用，女巫不再得知死者，也不能救
  act(1, 'kill', 4); act(2, 'kill', 4); act(3, 'check', 1);
  assert.deepEqual(r.actionsFor(p[4]).map(a => a.type), ['poison', 'skip']);
  assert.equal('tonightVictim' in r.view(p[4]).you, false);
});

test('獵人被殺可開槍，被毒不可', () => {
  let g = setup(SEVEN);
  g.act(1, 'kill', 5); g.act(2, 'kill', 5); g.act(3, 'check', 1); g.act(4, 'skip');
  assert.equal(g.r.phase, 'hunter');
  g.act(5, 'shoot', 1);
  assert.equal(g.p[1].alive, false);
  assert.equal(g.r.phase, 'speech');
  g = setup(SEVEN);
  g.act(1, 'kill', 5); g.act(2, 'kill', 5); g.act(3, 'check', 1); g.act(4, 'poison', 5);
  assert.equal(g.r.phase, 'speech');
});

test('同票無人出局；狼人全滅好人勝；人數相等狼人勝', () => {
  const FIVE = ['wolf', 'seer', 'witch', 'villager', 'villager'];
  let g = setup(FIVE);
  g.act(1, 'kill', 0); g.act(2, 'check', 1); g.act(3, 'skip');
  talkAll(g);
  g.act(1, 'vote', 2); g.act(2, 'vote', 1); g.act(3, 'vote', 0); g.act(4, 'vote', 0); g.act(5, 'vote', 0);
  assert.equal(g.r.phase, 'night');
  assert.equal(g.r.game.alive.length, 5);
  g.act(1, 'kill', 4); g.act(2, 'check', 3); g.act(3, 'poison', 1);
  assert.equal(g.r.game.winner, 'village');
  assert.ok(g.r.view(g.p[4]).players.every(x => x.role));

  g = setup(FIVE);
  g.act(1, 'kill', 2); g.act(2, 'check', 3); g.act(3, 'poison', 4);
  talkAll(g);
  assert.equal(g.r.game.alive.length, 3);
  g.act(1, 'vote', 5); g.act(3, 'vote', 5); g.act(5, 'vote', 1);
  assert.equal(g.r.game.winner, 'wolf');
  g.r.act(g.p[1], { type: 'start' });
  assert.equal(g.r.phase, 'night');
});

test('全員不動作也會靠逾時一路推進', async () => {
  const s = 0.01;
  const r = new Room('TEST2', { nightSec: s, witchSec: s, speechSec: s, discussSec: s, voteSec: s });
  for (let i = 0; i < 6; i++) r.join(`P${i}`);
  r.start();
  await new Promise(x => setTimeout(x, 600));
  assert.ok(r.game.day >= 2);
});

const sevens = (n, settings) => {
  const r = new Room('TEST7', settings);
  for (let i = 1; i <= n; i++) r.join(`P${i}`);
  r.act(r.players[0], { type: 'game', game: 'sevens' });
  r.act(r.players[0], { type: 'start' });
  return r;
};

test('排七：有牌必出、只能接兩端、結算正確', () => {
  for (let n = 3; n <= 8; n++) for (let k = 0; k < 30; k++) {
    const r = sevens(n), g = r.game;
    assert.equal([...g.hands.values()].flat().length, 52);
    assert.deepEqual(r.view(g.turn).actions.find(a => a.type === 'play').cards, ['S7']);
    let turns = 0;
    while (r.phase === 'play') {
      const p = g.turn, [a] = g.actionsFor(p);
      const hand = g.hands.get(p);
      if (a.type === 'play') {
        assert.throws(() => r.act(p, { type: 'cover', card: hand[0] }));
        const bad = hand.find(c => !a.cards.includes(c));
        if (bad) assert.throws(() => r.act(p, { type: 'play', card: bad }));
      } else assert.deepEqual(a.cards, hand);
      const other = r.players.find(x => x !== p);
      assert.throws(() => r.act(other, { type: a.type, card: a.cards[0] }));
      r.act(p, { type: a.type, card: a.cards[k % a.cards.length] });
      turns++;
    }
    assert.equal(turns, 52);
    const v = r.view(r.players[0]);
    assert.equal(r.phase, 'over');
    const min = Math.min(...v.players.map(x => x.score));
    assert.deepEqual([...v.winner].sort(), v.players.filter(x => x.score === min).map(x => x.seat).sort());
    // 桌上張數加蓋牌張數必為 52
    const placed = Object.values(g.table).reduce((s, x) => s + (x ? x[1] - x[0] + 1 : 0), 0);
    assert.equal(placed + v.players.reduce((s, x) => s + x.coveredCount, 0), 52);
  }
});

test('排七：別人的手牌與蓋牌不外洩', () => {
  const r = sevens(8), g = r.game;
  while (r.phase === 'play' && ![...g.covered.values()].flat().length) { const [a] = g.actionsFor(g.turn); r.act(g.turn, { type: a.type, card: a.cards[0] }); }
  const owner = r.players.find(p => g.covered.get(p).length), card = g.covered.get(owner)[0];
  const watcher = r.players.find(p => p !== owner);
  assert.equal(JSON.stringify(r.view(watcher)).includes(`"${card}"`), false);
  assert.ok(r.view(watcher).players.every(x => !('covered' in x) && !('hand' in x)));
  assert.doesNotMatch(texts(watcher), /你蓋了 [♠♥♦♣]/);
  assert.match(texts(owner), /你蓋了 [♠♥♦♣]/);
});

test('換遊戲：限制、設定各自獨立、規則重發', () => {
  const r = new Room('TEST8');
  for (let i = 1; i <= 9; i++) r.join(`P${i}`);
  const [host, p2] = r.players;
  assert.throws(() => r.act(p2, { type: 'game', game: 'sevens' }));
  assert.throws(() => r.act(host, { type: 'game', game: 'sevens' }), /最多 8 人/);
  assert.throws(() => r.act(host, { type: 'game', game: 'constructor' }));
  r.act(p2, { type: 'leave' });
  r.act(host, { type: 'game', game: 'sevens' });
  assert.equal(r.settings.maxPlayers, 8);
  assert.match(texts(host), /《排七》規則/);
  r.act(host, { type: 'start' });
  assert.throws(() => r.act(host, { type: 'game', game: 'werewolf' }));
  const late = () => r.join('late');
  assert.throws(late, /已滿/);
});

test('排七：全員逾時也會自動打完', async () => {
  const r = sevens(4, { turnSec: 0.001 });
  await new Promise(x => setTimeout(x, 500));
  assert.equal(r.phase, 'over');
});

test('store 共用房間管理與 Agent 說明產生正確', () => {
  const store = createBoardgameStore({ maxRooms: 2 });
  const r1 = store.createRoom();
  const p = r1.join('小美');
  assert.equal(store.getRoom(r1.code.toLowerCase()), r1);
  assert.equal(store.findPlayer(r1, `Bearer ${p.token}`), p);
  assert.throws(() => store.findPlayer(r1, 'Bearer wrong'), /token 無效/);
  assert.throws(() => store.getRoom('ZZZZZ'), /找不到這個房間/);

  const guide = renderAgentGuide({ apiBase: 'https://lenbotai.com/api/boardgame', roomCode: r1.code });
  assert.match(guide, new RegExp(`https://lenbotai\\.com/api/boardgame/rooms/${r1.code}/join`));
  assert.match(guide, new RegExp(`https://lenbotai\\.com/api/boardgame/rooms/${r1.code}/poll`));
  store.deleteRoom(r1.code);
  assert.equal(store.rooms.size, 0);
});

test('會員帳號身分綁定與離線座位接手（保留手牌與回合）', () => {
  const store = createBoardgameStore();
  const r = store.createRoom();
  const p1 = r.join('小明', 'human', { userId: 101 });
  const p1Again = r.join('換個名字', 'human', { userId: 101 });
  assert.equal(p1Again, p1);
  assert.equal(r.players.length, 1);
  assert.equal(store.findRoomByUserId(101)?.player, p1);

  const p2 = r.join('小華', 'human', { userId: 102 });
  const p3 = r.join('小美', 'human');
  r.act(p1, { type: 'game', game: 'sevens' });
  r.act(p1, { type: 'start' });

  // 在線玩家不可被接手
  assert.throws(() => r.takeover(p2.seat, '路人'), /目前在線上/);

  // p2 暫離座位 → 立刻顯示離線且可被接手，原手牌完整保留
  const origHand = [...r.game.hands.get(p2)];
  const oldToken = p2.token;
  r.act(p2, { type: 'detach' });
  assert.equal(r.online(p2), false);

  const taken = r.takeover(p2.seat, '救火隊', { userId: 205 });
  assert.equal(taken, p2);
  assert.notEqual(taken.token, oldToken);
  assert.equal(taken.name, '救火隊');
  assert.equal(taken.userId, 205);
  assert.deepEqual(r.game.hands.get(taken), origHand);

  // 觀戰者也能在房內接手離線座位
  const spec = r.join('觀戰者');
  r.act(p3, { type: 'detach' });
  const specActions = r.actionsFor(spec);
  assert.ok(specActions.some(a => a.type === 'takeover' && a.targets.includes(p3.seat)));
  const specToken = spec.token;
  r.act(spec, { type: 'takeover', target: p3.seat });
  assert.equal(p3.token, specToken);
  assert.equal(p3.name, '觀戰者');
  assert.equal(r.players.includes(spec), false);
  store.deleteRoom(r.code);
});

test('關閉房間機制：房主關閉、全員離場與全員離線逾時自動關閉', () => {
  const store = createBoardgameStore({ allOfflineMs: 1000 });
  const r1 = store.createRoom();
  const host = r1.join('房主');
  const guest = r1.join('玩家');
  assert.throws(() => r1.act(guest, { type: 'close' }), /只有房主/);
  r1.act(host, { type: 'close' });
  assert.equal(r1.closed, true);
  assert.equal(store.rooms.has(r1.code), false);

  // 最後一人離開 → 房間立即關閉
  const r2 = store.createRoom();
  const solo = r2.join('獨行俠');
  r2.act(solo, { type: 'leave' });
  assert.equal(r2.closed, true);
  assert.equal(store.rooms.has(r2.code), false);

  // 所有人離線超過 allOfflineMs → 自動關閉
  const r3 = store.createRoom();
  const a = r3.join('A');
  const b = r3.join('B');
  a.lastSeen = 0;
  b.lastSeen = 0;
  const t0 = Date.now();
  store.cleanup(t0);
  assert.equal(store.rooms.has(r3.code), true);
  store.cleanup(t0 + 1001);
  assert.equal(r3.closed, true);
  assert.equal(store.rooms.has(r3.code), false);
});
