export const MIN_PLAYERS = 4;
export const MAX_PLAYERS = 18;

export const ROLES = {
  wolf: { name: '狼人', team: 'wolf', desc: '每晚與狼隊友密談，並共同選一人擊殺。' },
  seer: { name: '預言家', team: 'village', desc: '每晚查驗一人，得知對方是狼人或好人。' },
  witch: { name: '女巫', team: 'village', desc: '有一瓶解藥、一瓶毒藥，每晚最多用一瓶。' },
  hunter: { name: '獵人', team: 'village', desc: '出局時可開槍帶走一人；被毒死則不能開槍。' },
  villager: { name: '平民', team: 'village', desc: '沒有夜間能力，靠發言與投票找出狼人。' },
};

// 人數 -> 預設狼人數；7 人以上才有獵人，其餘補平民
const WOLVES = { 4: 1, 5: 1, 6: 2, 7: 2, 8: 2, 9: 3, 10: 3, 11: 3, 12: 4, 13: 4, 14: 4, 15: 5, 16: 5, 17: 5, 18: 6 };
// 狼人必須少於一半，否則開局就分出勝負
export const maxWolves = n => Math.floor((n - 1) / 2);

// wolves 為 0 時採用預設狼人數
export function rolesFor(n, wolves = 0) {
  const roles = [...Array(wolves || WOLVES[n]).fill('wolf'), 'seer', 'witch'];
  if (n >= 7) roles.push('hunter');
  while (roles.length < n) roles.push('villager');
  return roles;
}

export function roleSummary(n, wolves = 0) {
  const count = {};
  for (const r of rolesFor(n, wolves)) count[r] = (count[r] || 0) + 1;
  return Object.entries(count).map(([r, c]) => `${ROLES[r].name}×${c}`).join('、');
}

export function rulesText() {
  const table = [];
  for (let n = MIN_PLAYERS; n <= MAX_PLAYERS; n++) table.push(`  ${n} 人：${roleSummary(n)}`);
  return `【勝負】
狼人全部出局，好人陣營獲勝。
存活狼人數大於或等於其他存活人數，狼人陣營獲勝。

【角色】
${Object.values(ROLES).map(r => `  ${r.name}：${r.desc}`).join('\n')}

【流程】
1. 夜晚：狼人密談並選擇目標，預言家同時查驗一人。狼人全員選同一目標即定案；時間到仍不一致則取最多票，同票隨機。
2. 女巫：解藥還在時會得知今晚誰被殺，可救人、毒人或不行動。只有第一夜可以自救。
3. 天亮：公布昨晚出局的人，不公布死因與身分。
4. 輪流發言：輪到的人可發多則訊息，再按結束發言。
5. 自由討論：所有存活玩家都能說話，全員按準備投票即提前結束。
6. 投票：可棄票，投出後不能更改。最高票出局，同票則無人出局。投票結束後公開每個人投給誰。
7. 被投票出局的人可留遺言，然後進入下一夜。

【補充】
每個階段都有時限，逾時視為不行動或棄票。
出局者與中途加入的觀戰者只能在亡者頻道說話，存活玩家看不到。
所有身分在遊戲結束時公開。

【人數配置】
以下是預設值。房主可以調整人數上限與狼人數，實際配置以開局公告為準。
${table.join('\n')}`;
}
