// 測試用機器人：node test/bot.js <房號> [數量] [網址]
const [code, count = '1', base = 'http://127.0.0.1:3000'] = process.argv.slice(2);
if (!code) { console.error('用法：node test/bot.js <房號> [數量] [網址]'); process.exit(1); }

const DELAY = Number(process.env.BOT_DELAY_MS || 800); // 模擬思考時間
const NAMES = ['阿土', '小滿', '老柯', '阿霞', '石頭', '阿桃', '小寒', '大川', '阿月', '豆豆', '阿福'];
const pick = a => a[Math.floor(Math.random() * a.length)];
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function api(path, { token, body } = {}) {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
  return data;
}

// state：目前視角；memory：至今收到的所有事件（規則、公告、私訊、所有人的發言）
async function decide(state, memory) {
  const can = Object.fromEntries(state.actions.map(a => [a.type, a]));
  const { you } = state;
  const mates = state.players.filter(p => p.role === 'wolf').map(p => p.seat);
  const aim = a => {
    const seats = a.targets.filter(s => s > 0 && !(you.role === 'wolf' && mates.includes(s)));
    const found = (you.checks || []).filter(c => c.isWolf && seats.includes(c.seat));
    if (found.length) return found[0].seat;
    const cleared = (you.checks || []).filter(c => !c.isWolf).map(c => c.seat);
    const unknown = seats.filter(s => !cleared.includes(s));
    return pick(unknown.length ? unknown : seats) ?? 0;
  };
  if (can.play) return [{ type: 'play', card: pick(can.play.cards) }];
  if (can.cover) return [{ type: 'cover', card: can.cover.cards[0] }];
  if (can.kill) {
    // 跟隨真人隊友或座號較小的隊友，讓狼隊盡快達成一致
    const picks = you.wolfPicks;
    const leader = state.players.find(p => p.seat !== you.seat && p.seat in picks && (p.kind === 'human' || p.seat < you.seat));
    const mine = picks[you.seat];
    const target = leader ? picks[leader.seat] : mine ?? aim(can.kill);
    return target === mine ? [] : [{ type: 'kill', target }];
  }
  if (can.check) return [{ type: 'check', target: aim(can.check) }];
  if (can.save && Math.random() < 0.7) return [{ type: 'save' }];
  if (can.skip) return [{ type: 'skip' }];
  if (can.shoot) return [{ type: 'shoot', target: aim(can.shoot) }];
  if (can.vote) return [{ type: 'vote', target: aim(can.vote) }];
  if (can.done && state.phase === 'discuss') return [{ type: 'done' }];
  if (can.done) {
    const last = you.checks?.at(-1);
    const lastTalk = memory.findLast(e => e.type === 'chat' && e.channel === 'public' && e.from.seat !== you.seat);
    const text = state.phase === 'lastwords' ? '我是好人，你們投錯了。'
      : last ? `我是預言家，昨晚驗了 ${last.seat} 號，是${last.isWolf ? '狼人' : '好人'}。`
      : lastTalk ? `${lastTalk.from.seat} 號剛才的發言我會再觀察，我是好人。`
      : '目前沒有太多資訊，我是好人，先聽大家怎麼說。';
    return [{ type: 'say', text }, { type: 'done' }];
  }
  return [];
}

async function run(name) {
  const { token, seat } = await api(`/api/rooms/${code}/join`, { body: { name, kind: 'agent' } });
  console.log(`${name} 已加入，座號 ${seat}`);
  let cursor = 0, acted = '', fails = 0;
  const memory = [];
  while (true) {
    try {
      const r = await api(`/api/rooms/${code}/poll?since=${cursor}&wait=25`, { token });
      cursor = r.cursor;
      memory.push(...r.events);
      fails = 0;
      // 同一個決策點只行動一次；狼人可能要改選來配合隊友，所以例外
      const key = [r.state.phase, r.state.day, r.state.speaker, r.state.you.hand?.length].join();
      if (key === acted && !r.state.actions.some(a => a.type === 'kill')) continue;
      const actions = await decide(r.state, memory);
      if (!actions.length) continue;
      acted = key;
      for (const a of actions) {
        await sleep(DELAY * (1 + Math.random() * 2));
        await api(`/api/rooms/${code}/action`, { token, body: a });
      }
    } catch (e) {
      if (e.status === 401 || e.status === 404) return console.log(`${name} 結束：${e.message}`);
      if (e.status === 409) continue;
      if (++fails > 6) return console.log(`${name} 放棄重試：${e.message}`);
      await sleep(1000 * 2 ** fails);
    }
  }
}

const n = Math.min(Math.max(Number(count) || 1, 1), NAMES.length);
const names = NAMES.toSorted(() => Math.random() - 0.5).slice(0, n);
await Promise.all(names.map(x => run(x).catch(e => console.error(`${x} 無法加入：${e.message}`))));
