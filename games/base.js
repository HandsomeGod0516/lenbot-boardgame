export class GameError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export const label = p => `${p.seat} 號 ${p.name}`;

// 遊戲的共同介面。房間負責玩家、訊息、計時與房主操作，遊戲只管自己的規則。
// 子類別需提供 static info 與 start / actionsFor / act / sayChannel / view。
export class Game {
  constructor(room) {
    this.room = room;
    this.joined = new Set(room.players); // 中途進來的人不在內，視為觀戰
  }
  // 開局前檢查設定，不合就丟 GameError
  check() {}
  get players() { return this.room.players; }
  get phase() { return this.room.phase; }
  get settings() { return this.room.settings; }
  get alive() { return this.players.filter(p => p.alive); }
  bySeat(seat) { return this.room.bySeat(seat); }
  announce(text, extra) { this.room.announce(text, extra); }
  tell(p, text, extra) { this.room.tell(p, text, extra); }
  emit(to, type, text, extra) { this.room.emit(to, type, text, extra); }
  touch() { this.room.touch(); }
  enter(phase, sec, onTimeout) { this.room.enter(phase, sec, onTimeout); }
  // 說話時誰聽得到
  listeners() { return this.players; }
}

// 驗證座號目標，回傳數字座號
export function pickSeat(action, target) {
  const seat = /^\d{1,2}$/.test(String(target)) ? Number(target) : NaN;
  if (!action.targets.includes(seat)) throw new GameError(`目標無效，可選：${action.targets.join(', ')}`);
  return seat;
}
