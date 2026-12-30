<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

interface AuthUser {
  id: number
  username: string
  display_name: string | null
  role: string
}

interface PlayerView {
  seat: number
  name: string
  kind: 'human' | 'agent'
  alive: boolean
  online: boolean
  isHost: boolean
  spectator: boolean
  role?: string | null
  roleName?: string | null
  cards?: number | null
  coveredCount?: number
  score?: number | null
  acted?: boolean
}

interface ActionOption {
  id: string
  name: string
}

interface ActionItem {
  type: string
  label: string
  channel?: string
  maxLength?: number
  targets?: number[]
  skipLabel?: string
  cards?: string[]
  options?: ActionOption[]
}

interface SettingMeta {
  name: string
  min: number
  max: number
}

interface GameEventItem {
  rev: number
  time: number
  type: 'rules' | 'system' | 'private' | 'chat'
  text: string
  channel?: 'public' | 'wolf' | 'dead'
  cue?: string
  from?: { seat: number; name: string; kind: string }
}

interface GameState {
  room: string
  game: string
  gameName: string
  phase: string
  phaseName: string
  day?: number
  speaker?: number | null
  turn?: number | null
  winner?: string | number[] | null
  secondsLeft: number | null
  table?: Record<string, { low: string; high: string } | null> | null
  you: {
    seat: number
    name: string
    alive: boolean
    isHost: boolean
    role?: string | null
    roleName?: string | null
    roleDesc?: string | null
    checks?: Array<{ day: number; seat: number; isWolf: boolean }>
    potions?: { antidote: boolean; poison: boolean }
    hand?: string[]
    covered?: string[]
    coveredPoints?: number
  }
  players: PlayerView[]
  actions: ActionItem[]
  settings: Record<string, number>
  settingInfo: Record<string, SettingMeta>
  minPlayers: number
  maxPlayers: number
}

const props = withDefaults(defineProps<{
  initialRoomCode?: string
  apiBase?: string
  inviteBase?: string
  memberOnlyCreate?: boolean
  publicMode?: boolean
}>(), {
  initialRoomCode: '',
  apiBase: '/api/boardgame',
  inviteBase: '/boardgame/r',
  memberOnlyCreate: true,
  publicMode: false,
})

const SUITS: Record<string, string> = { S: '♠', H: '♥', D: '♦', C: '♣' }
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K']
const DAY_PHASES = ['speech', 'discuss', 'vote', 'lastwords']
const ROOFS = ['M4 20 22 5 40 20z', 'M4 20 10 8H34L40 20z', 'M4 20V12L40 6V20z']

const cardText = (c: string) => (SUITS[c[0]] || '') + c.slice(1)
const storeKey = (code: string) => `boardgame:${code.toUpperCase()}`

const authChecked = ref(false)
const me = ref<AuthUser | null>(null)
const isMember = computed(() => !!me.value)

const playerName = ref('')
const roomCodeInput = ref('')
const homeError = ref('')
const entering = ref(false)
const agentGuideText = ref('')
const copyLabel = ref('複製邀請連結')

interface PublicSeat {
  seat: number
  name: string
  online: boolean
  isHost: boolean
  inGame: boolean
  isMe: boolean
}
interface PublicRoomInfo {
  room: string
  gameName: string
  phase: string
  inGame: boolean
  maxPlayers: number
  players: PublicSeat[]
}
const roomSeats = ref<PublicRoomInfo | null>(null)
const myActiveRoom = ref<{ room: string; token: string; seat: number; gameName: string } | null>(null)
let seatsTimer: ReturnType<typeof setInterval> | null = null

const session = ref<{ room: string; token: string } | null>(null)
const state = ref<GameState | null>(null)
const events = ref<GameEventItem[]>([])
const target = ref<number | null>(null)
const selectedCard = ref<string | null>(null)
const deadline = ref<number | null>(null)
const secondsLeft = ref<number | null>(null)
const sending = ref(false)
const gameError = ref('')
const sayText = ref('')

const rulesOpen = ref(false)
const rulesText = ref('')
const logEl = ref<HTMLOListElement | null>(null)
const sayInputEl = ref<HTMLInputElement | null>(null)

let cursor = 0
let pollEpoch = 0
let pollAbort: AbortController | null = null
let resumingPoll = false
let retryWake: (() => void) | null = null
let clockTimer: ReturnType<typeof setInterval> | null = null
let copyTimer: ReturnType<typeof setTimeout> | null = null
let follow = true
let lastScrollTop = 0
let lastTurnKey = ''
const activeTheme = ref<'night' | 'day' | 'felt'>('night')

const cleanCode = computed(() => roomCodeInput.value.trim().toUpperCase())
const canSubmitHome = computed(() => {
  if (!playerName.value.trim()) return false
  if (cleanCode.value) return true
  return !props.memberOnlyCreate || isMember.value
})
const enterBtnText = computed(() => {
  if (cleanCode.value) return '加入房間'
  if (props.memberOnlyCreate && !isMember.value) return '請先輸入房號加入'
  return '開新房間'
})

const targetAction = computed(() => state.value?.actions.find(a => a.targets) || null)
const sayAction = computed(() => state.value?.actions.find(a => a.type === 'say') || null)
const gamePickAction = computed(() => state.value?.actions.find(a => a.type === 'game') || null)
const hasSettingsAction = computed(() => !!state.value?.actions.some(a => a.type === 'settings'))
const isIdlePhase = computed(() => state.value?.phase === 'lobby' || state.value?.phase === 'over')
const usableCards = computed(() => state.value?.actions.find(a => a.cards)?.cards || [])

const phaseTitle = computed(() => {
  const s = state.value
  if (!s) return ''
  const n = s.day && !['over', 'lobby', 'hunter'].includes(s.phase)
    ? `第 ${s.day} ${activeTheme.value === 'day' ? '天' : '夜'} `
    : ''
  return n + s.phaseName
})

const loginHref = computed(() => {
  const back = cleanCode.value
    ? `${props.inviteBase}/${cleanCode.value}`
    : '/projects/boardgame'
  return `/login?redirect=${encodeURIComponent(back)}`
})

async function api<T = any>(path: string, opts: { body?: Record<string, unknown>; signal?: AbortSignal } = {}): Promise<T> {
  const headers: Record<string, string> = {}
  if (opts.body) headers['Content-Type'] = 'application/json'
  if (session.value?.token) headers.Authorization = `Bearer ${session.value.token}`
  const res = await fetch(`${props.apiBase}${path}`, {
    method: opts.body ? 'POST' : 'GET',
    credentials: 'same-origin',
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    signal: opts.signal,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const msg = data?.error || data?.statusMessage || data?.message || '連線異常，請稍後再試'
    throw Object.assign(new Error(msg), { status: res.status })
  }
  return data as T
}

async function fetchAgentGuide(roomCode?: string) {
  try {
    const q = roomCode ? `?room=${encodeURIComponent(roomCode)}` : ''
    const res = await fetch(`${props.apiBase}/agent-guide${q}`, { credentials: 'same-origin' })
    if (res.ok) agentGuideText.value = await res.text()
  } catch { /* 非關鍵 */ }
}

async function fetchRoomSeats(code: string) {
  const clean = code.trim().toUpperCase()
  if (!/^[A-Z0-9]{5}$/.test(clean)) { roomSeats.value = null; return }
  try {
    const res = await fetch(`${props.apiBase}/rooms/${encodeURIComponent(clean)}/seats`, { credentials: 'same-origin' })
    if (res.ok) roomSeats.value = await res.json() as PublicRoomInfo
    else roomSeats.value = null
  } catch {
    roomSeats.value = null
  }
}

async function fetchMyActiveRoom() {
  if (!isMember.value) { myActiveRoom.value = null; return null }
  try {
    const res = await fetch(`${props.apiBase}/my-room`, { credentials: 'same-origin' })
    if (res.ok) {
      const data = await res.json() as { room: string | null; token?: string; seat?: number; gameName?: string }
      myActiveRoom.value = data?.room && data.token
        ? { room: data.room, token: data.token, seat: data.seat || 1, gameName: data.gameName || '桌遊' }
        : null
      return myActiveRoom.value
    }
  } catch { /* ignore */ }
  myActiveRoom.value = null
  return null
}

const offlineSeats = computed(() =>
  (roomSeats.value?.players || []).filter(p => !p.online && p.inGame),
)

watch(cleanCode, (code) => {
  if (session.value) return
  if (/^[A-Z0-9]{5}$/.test(code)) {
    void fetchRoomSeats(code)
    void fetchAgentGuide(code)
  } else {
    roomSeats.value = null
  }
})

function readInitialRoomCode(): string {
  if (props.initialRoomCode) return props.initialRoomCode.trim().toUpperCase()
  const params = new URLSearchParams(window.location.search)
  const qRoom = params.get('room')?.trim().toUpperCase()
  if (qRoom && /^[A-Z0-9]{5}$/.test(qRoom)) return qRoom
  const m = window.location.pathname.match(/\/r\/([A-Za-z0-9]{5})$/)
  return m ? m[1].toUpperCase() : ''
}

function updateBrowserUrl(roomCode: string | null) {
  if (typeof window === 'undefined') return
  if (props.publicMode) {
    const next = roomCode ? `${props.inviteBase}/${roomCode}` : '/boardgame'
    if (window.location.pathname !== next) window.history.replaceState(null, '', next)
    return
  }
  // 在 /projects/boardgame 內維持原路由，用 ?room= 記住目前房號方便重整復原
  const url = new URL(window.location.href)
  if (roomCode) url.searchParams.set('room', roomCode)
  else url.searchParams.delete('room')
  window.history.replaceState(null, '', url.pathname + url.search)
}

function showHome(message = '') {
  pollEpoch++
  pollAbort?.abort()
  pollAbort = null
  session.value = null
  state.value = null
  events.value = []
  target.value = null
  selectedCard.value = null
  deadline.value = null
  secondsLeft.value = null
  gameError.value = ''
  activeTheme.value = 'night'
  homeError.value = message
  if (typeof document !== 'undefined') document.title = '派對桌遊館'
}

function forget(message: string) {
  if (session.value?.room && typeof localStorage !== 'undefined') {
    localStorage.removeItem(storeKey(session.value.room))
  }
  updateBrowserUrl(null)
  roomCodeInput.value = ''
  showHome(message)
}

async function onEnterSubmit(takeoverSeat?: number) {
  homeError.value = ''
  const name = playerName.value.trim()
  const code = cleanCode.value
  if (!name && takeoverSeat == null) { homeError.value = '請輸入你的名字'; return }
  if (!code && props.memberOnlyCreate && !isMember.value) {
    homeError.value = '建立新房間僅限會員，請先登入或輸入房號加入遊戲'
    return
  }
  if (takeoverSeat == null) {
    // 若登入會員原本就在這個房間內，優先拿伺服器上的既有座位，不開新身分
    if (myActiveRoom.value && code && myActiveRoom.value.room === code) {
      enterRoom(myActiveRoom.value.room, myActiveRoom.value.token)
      return
    }
    const saved = code && typeof localStorage !== 'undefined' ? localStorage.getItem(storeKey(code)) : null
    if (saved) {
      enterRoom(code, saved)
      return
    }
  }
  entering.value = true
  try {
    const path = code ? `/rooms/${encodeURIComponent(code)}/join` : '/rooms'
    const body: Record<string, unknown> = { name }
    if (takeoverSeat != null) body.takeoverSeat = takeoverSeat
    const r = await api<{ room: string; token: string }>(path, { body })
    if (typeof localStorage !== 'undefined') {
      if (name) localStorage.setItem('boardgame:name', name)
      localStorage.setItem(storeKey(r.room), r.token)
      localStorage.setItem('boardgame:lastRoom', r.room)
    }
    enterRoom(r.room, r.token)
  } catch (err: any) {
    homeError.value = err?.message || '進入失敗'
    if (code) void fetchRoomSeats(code)
  } finally {
    entering.value = false
  }
}

function enterRoom(room: string, token: string) {
  const epoch = ++pollEpoch
  pollAbort?.abort()
  const mine = { room: room.toUpperCase(), token }
  session.value = mine
  updateBrowserUrl(mine.room)
  cursor = 0
  target.value = null
  selectedCard.value = null
  events.value = []
  follow = true
  gameError.value = ''
  fetchAgentGuide(mine.room)
  void pollLoop(mine, epoch)
}

function stickLog() {
  if (!follow || !logEl.value) return
  logEl.value.scrollTop = logEl.value.scrollHeight
}

function onLogScroll() {
  const l = logEl.value
  if (!l) return
  if (l.scrollHeight - l.scrollTop - l.clientHeight < 60) follow = true
  else if (l.scrollTop < lastScrollTop) follow = false
  lastScrollTop = l.scrollTop
}

async function pollLoop(mine: { room: string; token: string }, epoch: number) {
  let fails = 0
  let immediate = true
  while (pollEpoch === epoch && session.value) {
    // 手機切到背景時暫停重試，等回到前景由 visibilitychange 立刻喚醒
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden' && fails > 0) {
      await new Promise<void>(resolve => { retryWake = resolve })
      retryWake = null
      if (pollEpoch !== epoch) return
      fails = 0
      immediate = true
    }

    const ac = new AbortController()
    pollAbort = ac
    const timeout = setTimeout(() => ac.abort(), 40_000)
    try {
      const wait = immediate || !state.value ? 0 : 25
      immediate = false
      const r = await api<{ cursor: number; state: GameState; events: GameEventItem[] }>(
        `/rooms/${encodeURIComponent(mine.room)}/poll?since=${cursor}&wait=${wait}`,
        { signal: ac.signal },
      )
      clearTimeout(timeout)
      if (pollEpoch !== epoch) return
      if (fails || gameError.value) gameError.value = ''
      fails = 0
      cursor = r.cursor
      state.value = r.state
      deadline.value = r.state.secondsLeft == null ? null : Date.now() + r.state.secondsLeft * 1000
      syncThemeAndTurn(r.state)
      if (r.events.length) {
        events.value = [...events.value, ...r.events]
        await nextTick()
        stickLog()
      }
      tickClock()
    } catch (err: any) {
      clearTimeout(timeout)
      if (pollEpoch !== epoch) return
      if (resumingPoll) {
        resumingPoll = false
        fails = 0
        immediate = true
        continue
      }
      if (err?.status === 401 || err?.status === 404 || err?.status === 410) {
        forget(err.message)
        return
      }
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        fails = 1
        continue
      }
      fails++
      gameError.value = '連線中斷，正在重新連線…'
      await new Promise<void>(resolve => {
        const t = setTimeout(() => { retryWake = null; resolve() }, Math.min(800 * 2 ** (fails - 1), 8_000))
        retryWake = () => { clearTimeout(t); retryWake = null; resolve() }
      })
    }
  }
}

/** 手機切畫面回來或網路恢復時，立即取消舊逾時／凍結連線並馬上同步最新狀態 */
function resumeConnectionNow() {
  if (!session.value) return
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
  gameError.value = ''
  if (retryWake) {
    retryWake()
    return
  }
  if (pollAbort) {
    resumingPoll = true
    pollAbort.abort()
  }
}

function syncThemeAndTurn(s: GameState) {
  if (!targetAction.value?.targets?.includes(target.value ?? -1)) target.value = null
  if (!s.actions.some(a => a.cards?.includes(selectedCard.value ?? ''))) selectedCard.value = null
  if (s.game === 'sevens') activeTheme.value = 'felt'
  else if (s.phase !== 'hunter') {
    activeTheme.value = DAY_PHASES.includes(s.phase) || (s.phase === 'over' && s.winner === 'village') ? 'day' : 'night'
  }
  const waiting = s.phase !== 'lobby' && s.phase !== 'over' && s.actions.some(a => a.type !== 'say')
  if (typeof document !== 'undefined') {
    document.title = waiting ? `● 輪到你了｜${s.gameName}` : s.gameName
  }
  const key = `${s.day}${s.phase}${s.speaker}${s.turn}`
  if (key !== lastTurnKey) {
    lastTurnKey = key
    gameError.value = ''
    if (s.speaker === s.you.seat) {
      void nextTick(() => sayInputEl.value?.focus())
    }
  }
}

function tickClock() {
  secondsLeft.value = deadline.value ? Math.max(0, Math.ceil((deadline.value - Date.now()) / 1000)) : null
}

async function act(body: Record<string, unknown>) {
  if (sending.value || !session.value) return false
  sending.value = true
  try {
    await api(`/rooms/${encodeURIComponent(session.value.room)}/action`, { body })
    gameError.value = ''
    return true
  } catch (err: any) {
    gameError.value = err?.message || '操作失敗'
    return false
  } finally {
    sending.value = false
  }
}

async function runAction(body: Record<string, unknown>) {
  if (await act(body)) {
    target.value = null
    selectedCard.value = null
  }
}

async function onSaySubmit() {
  const text = sayText.value.trim()
  if (text && await act({ type: 'say', text })) sayText.value = ''
  sayInputEl.value?.focus()
}

function onSayKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && (e.isComposing || e.keyCode === 229)) e.preventDefault()
}

async function onCloseRoomClick() {
  if (!window.confirm('確定關閉整個房間？房內所有玩家都會被移出。')) return
  const currentRoom = session.value?.room
  pollEpoch++
  pollAbort?.abort()
  await act({ type: 'close' })
  if (typeof localStorage !== 'undefined' && currentRoom) {
    localStorage.removeItem(storeKey(currentRoom))
    if (localStorage.getItem('boardgame:lastRoom') === currentRoom) {
      localStorage.removeItem('boardgame:lastRoom')
    }
  }
  myActiveRoom.value = null
  updateBrowserUrl(null)
  roomCodeInput.value = ''
  showHome('已關閉房間')
}

async function onLeaveClick() {
  if (state.value?.actions.some(a => a.type === 'leave')) {
    if (window.confirm('確定離開房間？')) {
      if (typeof localStorage !== 'undefined' && session.value?.room) {
        localStorage.removeItem(storeKey(session.value.room))
        if (localStorage.getItem('boardgame:lastRoom') === session.value.room) {
          localStorage.removeItem('boardgame:lastRoom')
        }
      }
      await act({ type: 'leave' })
      myActiveRoom.value = null
    }
  } else if (window.confirm('遊戲進行中，暫離座位後你會立刻顯示離線，其他玩家可接手你的座位；你也可以隨時回來。')) {
    const currentRoom = session.value?.room
    pollEpoch++
    pollAbort?.abort()
    await act({ type: 'detach' })
    updateBrowserUrl(null)
    showHome()
    if (currentRoom) {
      roomCodeInput.value = currentRoom
      void fetchRoomSeats(currentRoom)
    }
  }
}

async function onSettingChange(key: string, event: Event) {
  const input = event.target as HTMLInputElement
  const val = Number(input.value)
  if (!await act({ type: 'settings', settings: { [key]: val } }) && state.value) {
    input.value = String(state.value.settings[key])
  }
}

async function copyInviteLink() {
  if (!session.value) return
  const link = `${window.location.origin}${props.inviteBase}/${session.value.room}`
  try {
    await navigator.clipboard.writeText(link)
    copyLabel.value = '已複製'
  } catch {
    window.prompt('請手動複製邀請連結', link)
  }
  if (copyTimer) clearTimeout(copyTimer)
  copyTimer = setTimeout(() => { copyLabel.value = '複製邀請連結' }, 1500)
}

async function openRules() {
  try {
    const q = state.value?.game ? `?game=${encodeURIComponent(state.value.game)}` : ''
    const r = await api<{ rules: string }>(`/rules${q}`)
    rulesText.value = r.rules
    rulesOpen.value = true
  } catch (err: any) {
    const msg = err?.message || '讀取規則失敗'
    gameError.value = msg
    homeError.value = msg
  }
}

function playerNotes(p: PlayerView): string {
  const s = state.value
  if (!s) return ''
  const lobby = s.phase === 'lobby'
  const notes: string[] = []
  if (p.seat === s.you.seat) notes.push('你')
  if (p.roleName) notes.push(p.roleName)
  if (p.kind === 'agent' && !p.roleName) notes.push('Agent')
  if (p.isHost && !p.roleName) notes.push('房主')
  if (p.spectator) notes.push('觀戰')
  else if (!p.alive && !lobby) notes.push('出局')
  if (p.cards != null && s.phase !== 'over') notes.push(`${p.cards} 張`)
  if (p.coveredCount) notes.push(`蓋 ${p.coveredCount}`)
  if (p.score != null) notes.push(`${p.score} 點`)
  if (p.acted) notes.push('✓')
  if (!p.online) notes.push('離線')
  return notes.join('・') || '\u00a0'
}

function canPickPlayer(seat: number): boolean {
  return !!targetAction.value?.targets?.includes(seat)
}

function toggleTarget(seat: number) {
  if (!canPickPlayer(seat)) return
  target.value = target.value === seat ? null : seat
}

function suitCardClass(suit: string, rankIndex: number): string {
  const r = state.value?.table?.[suit]
  const lo = r ? RANKS.indexOf(r.low) : 1
  const hi = r ? RANKS.indexOf(r.high) : 0
  const isDown = rankIndex >= lo && rankIndex <= hi
  const isRed = suit === 'H' || suit === 'D'
  return `card ${isDown ? 'down' : 'empty'}${isRed ? ' red' : ''}`
}

const visibleActions = computed(() => {
  if (!state.value) return []
  return state.value.actions.filter(a => {
    if (['say', 'leave', 'detach', 'settings', 'game'].includes(a.type)) return false
    if (a.type === 'kick' && !target.value) return false
    return true
  })
})

onMounted(async () => {
  clockTimer = setInterval(tickClock, 500)
  document.addEventListener('visibilitychange', resumeConnectionNow)
  window.addEventListener('pageshow', resumeConnectionNow)
  window.addEventListener('online', resumeConnectionNow)
  // 大廳停留時每 5 秒刷新一次房間座位狀態（方便看到剛離線可接手的座位）
  seatsTimer = setInterval(() => {
    if (!session.value && /^[A-Z0-9]{5}$/.test(cleanCode.value)) void fetchRoomSeats(cleanCode.value)
  }, 5000)

  // 檢查是否為網站登入會員（未登入也不報錯，允許訪客用邀請連結加入）
  try {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin' })
    if (res.ok) {
      const data = await res.json() as { user?: AuthUser | null }
      me.value = data?.user ?? null
    }
  } catch {
    me.value = null
  } finally {
    authChecked.value = true
  }

  const params = new URLSearchParams(window.location.search)
  const nameFromQuery = params.get('name')?.trim().slice(0, 12) || ''
  playerName.value = nameFromQuery
    || (me.value?.display_name || me.value?.username || '').slice(0, 12)
    || localStorage.getItem('boardgame:name')
    || localStorage.getItem('werewolf:name')
    || ''

  const initCode = readInitialRoomCode()
  roomCodeInput.value = initCode
  void fetchAgentGuide(initCode || undefined)

  // 登入會員：直接向後端查這個帳號目前是否已經在某個房間（跨分頁／換頁面／跨裝置自動回到原座位）
  const active = await fetchMyActiveRoom()
  if (initCode) {
    if (active && active.room === initCode) {
      localStorage.setItem(storeKey(active.room), active.token)
      enterRoom(active.room, active.token)
      return
    }
    const saved = localStorage.getItem(storeKey(initCode))
    if (saved) {
      enterRoom(initCode, saved)
      return
    }
    void fetchRoomSeats(initCode)
    return
  }

  // 沒指定房號時（例如從其他頁面切回 /projects/boardgame 或從 Gather 打開遊戲機）：
  // 1) 登入會員若已在進行中的房間 → 自動回到原座位
  if (active) {
    localStorage.setItem(storeKey(active.room), active.token)
    enterRoom(active.room, active.token)
    return
  }
  // 2) 訪客同裝置切頁回來 → 若有上次房號 token 也自動嘗試復原
  const lastRoom = localStorage.getItem('boardgame:lastRoom')
  if (lastRoom) {
    const saved = localStorage.getItem(storeKey(lastRoom))
    if (saved) {
      enterRoom(lastRoom, saved)
      return
    }
  }
})

onBeforeUnmount(() => {
  pollEpoch++
  retryWake?.()
  pollAbort?.abort()
  if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', resumeConnectionNow)
  if (typeof window !== 'undefined') {
    window.removeEventListener('pageshow', resumeConnectionNow)
    window.removeEventListener('online', resumeConnectionNow)
  }
  if (clockTimer) clearInterval(clockTimer)
  if (seatsTimer) clearInterval(seatsTimer)
  if (copyTimer) clearTimeout(copyTimer)
})
</script>

<template>
  <div class="bg-root" :class="activeTheme">
    <!-- 大廳／進房畫面 -->
    <main v-if="!session" class="bg-home">
      <div class="moon" aria-hidden="true" />
      <h1>派對桌遊館</h1>
      <p class="subtitle">狼人殺、排七，真人與 AI Agent 同桌。</p>

      <div v-if="authChecked && memberOnlyCreate && !isMember" class="guest-banner">
        <strong>訪客模式：</strong>建立新房間僅限會員使用。你可以直接輸入朋友給的 5 碼房號加入，或
        <a :href="loginHref">登入會員開房</a>。
      </div>

      <form class="enter-form" @submit.prevent="onEnterSubmit()">
        <label>
          你的名字
          <input v-model="playerName" maxlength="12" autocomplete="nickname" required placeholder="最多 12 字">
        </label>
        <label>
          房號
          <input
            v-model="roomCodeInput"
            class="code-input"
            maxlength="5"
            autocomplete="off"
            autocapitalize="characters"
            :placeholder="memberOnlyCreate && !isMember ? '請輸入 5 碼房號' : '開新房間可留空'"
          >
        </label>
        <button class="primary" type="submit" :disabled="entering || !canSubmitHome">
          {{ entering ? '連線中…' : enterBtnText }}
        </button>
        <p v-if="homeError" class="error" role="alert">{{ homeError }}</p>
      </form>

      <!-- 離線座位接手區塊（當輸入的房號有玩家斷線／暫離時顯示） -->
      <section v-if="offlineSeats.length" class="takeover-box">
        <p class="takeover-title">
          房間 <b>{{ roomSeats?.room }}</b>（{{ roomSeats?.gameName }}）有玩家離線，可直接接手繼續玩：
        </p>
        <div class="takeover-list">
          <button
            v-for="s in offlineSeats"
            :key="s.seat"
            type="button"
            class="takeover-btn"
            :disabled="entering"
            @click="onEnterSubmit(s.seat)"
          >
            接手 {{ s.seat }} 號「{{ s.name }}」（離線）
          </button>
        </div>
      </section>

      <button type="button" class="link" @click="openRules">看規則</button>
      <details v-if="agentGuideText" class="agent-guide">
        <summary>我是 Agent，要怎麼加入？</summary>
        <pre>{{ agentGuideText }}</pre>
      </details>
    </main>

    <!-- 遊戲房間畫面 -->
    <main v-else class="bg-game">
      <header class="bg-header">
        <div class="bar">
          <strong class="phase">{{ phaseTitle || '連線中…' }}</strong>
          <span class="clock" :class="{ low: secondsLeft != null && secondsLeft <= 10 }" role="timer">
            {{ secondsLeft == null ? '' : `${secondsLeft} 秒` }}
          </span>
          <span class="spacer" />
          <button type="button" class="link" @click="openRules">規則</button>
          <button v-if="state?.you.isHost" type="button" class="link danger-link" @click="onCloseRoomClick">關閉房間</button>
          <button type="button" class="link" @click="onLeaveClick">離開</button>
        </div>

        <div v-if="state" class="village" role="group" aria-label="玩家">
          <button
            v-for="p in state.players"
            :key="p.seat"
            type="button"
            class="house"
            :disabled="!canPickPlayer(p.seat)"
            :aria-pressed="canPickPlayer(p.seat) ? target === p.seat : undefined"
            :class="{
              alive: p.alive || state.phase === 'lobby',
              out: !p.alive && state.phase !== 'lobby',
              speaking: (state.speaker ?? state.turn ?? null) === p.seat,
              can: canPickPlayer(p.seat) && targetAction?.type !== 'kick',
              picked: target === p.seat,
            }"
            @click="toggleTarget(p.seat)"
          >
            <svg viewBox="0 0 44 44" aria-hidden="true">
              <path class="wall" :d="ROOFS[p.seat % 3]" />
              <rect class="wall" x="8" y="19" width="28" height="23" />
              <rect class="window" x="26" y="25" width="7" height="9" />
              <text class="num" x="16" y="34">{{ p.seat }}</text>
            </svg>
            <span class="who">{{ p.name }}</span>
            <span class="tag" :class="{ wolf: p.role === 'wolf' }">{{ playerNotes(p) }}</span>
          </button>
        </div>
      </header>

      <!-- 個人身分／蓋牌區 -->
      <section v-if="state" class="me-box">
        <template v-if="state.game === 'sevens'">
          <template v-if="state.you.hand">
            <b>{{ state.you.covered?.length ? `你蓋了 ${state.you.coveredPoints} 點` : '你還沒有蓋牌' }}</b>
            <span v-if="state.you.covered?.length">　{{ state.you.covered.map(cardText).join(' ') }}</span>
          </template>
          <span v-else-if="state.phase === 'play'">你正在觀戰，下一局就能上場。</span>
        </template>
        <template v-else-if="state.you.role">
          <b>你是{{ state.you.roleName }}</b>
          <span>　{{ state.you.alive || state.phase === 'over' ? state.you.roleDesc : '你已出局，可以在亡者頻道聊天。' }}</span>
          <div v-if="state.you.checks?.length">
            查驗紀錄：{{ state.you.checks.map(c => `${c.seat} 號${c.isWolf ? '狼人' : '好人'}`).join('、') }}
          </div>
          <div v-if="state.you.potions">
            解藥{{ state.you.potions.antidote ? '還在' : '已用' }}，毒藥{{ state.you.potions.poison ? '還在' : '已用' }}
          </div>
        </template>
        <span v-else-if="state.phase !== 'lobby'">你正在觀戰，下一局就能上場。</span>
      </section>

      <!-- 等待大廳／換遊戲／邀請連結 -->
      <section v-if="state && isIdlePhase" class="lobby-box">
        <div class="games-bar" role="group" aria-label="選擇遊戲">
          <template v-if="gamePickAction?.options">
            <button
              v-for="o in gamePickAction.options"
              :key="o.id"
              type="button"
              :class="{ on: o.id === state.game }"
              :aria-pressed="o.id === state.game"
              @click="o.id !== state.game && runAction({ type: 'game', game: o.id })"
            >
              {{ o.name }}
            </button>
          </template>
          <span v-else>這局玩：{{ state.gameName }}</span>
        </div>

        <div class="invite">
          <span>房號 <b class="room-code">{{ session.room }}</b></span>
          <span>{{ state.players.length }}／{{ state.maxPlayers }} 人</span>
          <button type="button" @click="copyInviteLink">{{ copyLabel }}</button>
          <span class="hint-text">朋友（免登入）和 Agent 都用這條連結加入</span>
        </div>

        <details v-if="hasSettingsAction" class="settings-box">
          <summary>調整人數與時限</summary>
          <form class="settings-form" @submit.prevent>
            <label v-for="(meta, k) in state.settingInfo" :key="k">
              {{ meta.name }}
              <input
                type="number"
                :name="String(k)"
                :value="state.settings[k]"
                :min="meta.min"
                :max="meta.max"
                @change="onSettingChange(String(k), $event)"
              >
            </label>
          </form>
        </details>
      </section>

      <!-- 排七牌桌 -->
      <section v-if="state?.table" class="board-box" aria-label="牌桌">
        <div
          v-for="(icon, s) in SUITS"
          :key="s"
          class="suit"
          role="img"
          :aria-label="state.table[s] ? `${icon} 已出 ${state.table[s]!.low} 到 ${state.table[s]!.high}` : `${icon} 還沒出牌`"
        >
          <span class="icon">{{ icon }}</span>
          <span v-for="(rank, idx) in RANKS" :key="rank" :class="suitCardClass(s, idx)">
            {{ rank }}
          </span>
        </div>
      </section>

      <!-- 紀錄區 -->
      <ol ref="logEl" class="log-box" aria-live="polite" tabindex="0" aria-label="遊戲紀錄" @scroll="onLogScroll">
        <li
          v-for="e in events"
          :key="e.rev"
          :class="[e.type, e.channel && e.channel !== 'public' ? e.channel : '', e.cue ? 'cue' : '']"
        >
          <details v-if="e.type === 'rules'">
            <summary>遊戲規則</summary>
            <pre>{{ e.text }}</pre>
          </details>
          <template v-else-if="e.type === 'chat'">
            <span v-if="e.channel && e.channel !== 'public'" class="chan">
              {{ e.channel === 'wolf' ? '狼人密談' : '亡者' }}
            </span>
            <span v-if="e.from" class="from">{{ e.from.seat }} 號 {{ e.from.name }}</span>
            {{ e.text }}
          </template>
          <template v-else>
            {{ e.text }}
          </template>
        </li>
      </ol>

      <!-- 操作列與聊天 -->
      <footer class="bg-footer">
        <p v-if="gameError" class="error" role="alert">{{ gameError }}</p>

        <div v-if="state?.table && state.you.hand?.length" class="hand-wrap">
          <div class="hand-head">你的手牌（{{ state.you.hand.length }} 張）</div>
          <div class="hand-box" role="group" aria-label="你的手牌">
            <button
              v-for="c in state.you.hand"
              :key="c"
              type="button"
              class="card"
              :class="{
                red: c[0] === 'H' || c[0] === 'D',
                usable: usableCards.includes(c),
                picked: selectedCard === c,
              }"
              :disabled="!usableCards.includes(c)"
              :aria-pressed="selectedCard === c"
              @click="selectedCard = selectedCard === c ? null : c"
            >
              {{ cardText(c) }}
            </button>
          </div>
        </div>

        <div v-if="state" class="actions-box">
          <template v-for="a in visibleActions" :key="a.type">
            <!-- 出牌／蓋牌 -->
            <button
              v-if="a.cards"
              type="button"
              class="primary"
              :disabled="sending || !selectedCard || !a.cards.includes(selectedCard)"
              @click="selectedCard && runAction({ type: a.type, card: selectedCard })"
            >
              {{ selectedCard && a.cards.includes(selectedCard)
                ? `${a.label} ${cardText(selectedCard)}`
                : (a.type === 'play' ? '輪到你，點選要出的牌' : '沒有牌可出，點選要蓋掉的牌') }}
            </button>

            <!-- 選目標 -->
            <template v-else-if="a.targets">
              <button
                type="button"
                :class="{ primary: a.type !== 'kick' }"
                :disabled="sending || !target || target === 0 || !a.targets.includes(target)"
                @click="target && runAction({ type: a.type, target })"
              >
                {{ target && target !== 0 && a.targets.includes(target)
                  ? `${a.label} ${target} 號`
                  : `${a.label}…先點選上方的房子` }}
              </button>
              <button
                v-if="a.targets.includes(0)"
                type="button"
                :disabled="sending"
                @click="runAction({ type: a.type, target: 0 })"
              >
                {{ a.skipLabel || '跳過' }}
              </button>
            </template>

            <!-- 單一按鈕（開始、結束發言、解藥等） -->
            <button
              v-else
              type="button"
              :class="{ primary: a.type === 'start' || a.type === 'done' }"
              :disabled="sending"
              @click="runAction({ type: a.type })"
            >
              {{ a.label }}
            </button>
          </template>

          <span v-if="state.phase === 'lobby' && !state.actions.some(a => a.type === 'start')">
            {{ state.minPlayers - state.players.length > 0
              ? `還差 ${state.minPlayers - state.players.length} 人就能開始`
              : '等待房主開始遊戲' }}
          </span>
        </div>

        <form class="say-form" @submit.prevent="onSaySubmit">
          <input
            ref="sayInputEl"
            v-model="sayText"
            maxlength="500"
            autocomplete="off"
            aria-label="訊息"
            :disabled="!sayAction"
            :placeholder="sayAction ? `${sayAction.label}…` : '現在不能發言'"
            @keydown="onSayKeydown"
          >
          <button type="submit" :disabled="!sayAction || sending">送出</button>
        </form>
      </footer>
    </main>

    <!-- 規則彈窗 -->
    <div v-if="rulesOpen" class="rules-backdrop" @click.self="rulesOpen = false">
      <div class="rules-dialog" role="dialog" aria-modal="true" aria-label="遊戲規則">
        <h2>規則</h2>
        <pre class="rules-text">{{ rulesText }}</pre>
        <div class="rules-actions">
          <button type="button" class="primary" @click="rulesOpen = false">關閉</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.bg-root {
  --radius: 8px;
  font-family: "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", system-ui, sans-serif;
  line-height: 1.5;
  height: 100%;
  flex: 1 1 auto;
  min-height: 0;
  background: var(--ground);
  color: var(--ink);
  transition: background-color .8s, color .8s;
  border-radius: 10px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.bg-root.night {
  --sky: #17203a; --ground: #0f1628; --panel: #1f2a49; --line: #34416a;
  --ink: #e8ebf5; --soft: #a3aecb; --lit: #ffcf5c; --house: #2c3960;
  --off: #131b31; --red: #ff8573; --on-lit: #1b1a12; color-scheme: dark;
}
.bg-root.day {
  --sky: #c9e3f1; --ground: #f3f8fb; --panel: #ffffff; --line: #b4cad7;
  --ink: #1c2740; --soft: #4e6076; --lit: #ffbe2e; --house: #6d86a3;
  --off: #aebccb; --red: #b32d17; --on-lit: #1b1a12; color-scheme: light;
}
.bg-root.felt {
  --sky: #1b4a39; --ground: #123428; --panel: #1f5443; --line: #42806a;
  --ink: #eef5ef; --soft: #abcabc; --lit: #ffcf5c; --house: #3b7d67;
  --off: #14362c; --red: #ffa090; --on-lit: #1b1a12; color-scheme: dark;
}

.bg-root * { box-sizing: border-box; }

.bg-root button,
.bg-root input {
  font: inherit;
  color: inherit;
  border-radius: var(--radius);
  border: 1px solid var(--line);
  background: var(--panel);
  padding: .5rem .8rem;
  min-height: 44px;
}
.bg-root button { cursor: pointer; white-space: nowrap; }
.bg-root button:disabled,
.bg-root input:disabled { opacity: .5; cursor: default; }
.bg-root ::placeholder { color: var(--soft); opacity: 1; }
.bg-root button.primary {
  background: var(--lit);
  border-color: var(--lit);
  color: var(--on-lit);
  font-weight: 700;
}
.bg-root button.link {
  background: none;
  border: 0;
  text-decoration: underline;
  text-underline-offset: 3px;
  padding: .3rem .5rem;
}
.bg-root button.danger-link { color: var(--red); }
.error { color: var(--red); margin: 0; }

.bg-home {
  width: 100%;
  max-width: 24rem;
  margin: 0 auto;
  padding: 6vh 1.25rem 2rem;
  overflow-y: auto;
}
.bg-home h1 { font-size: 2.4rem; line-height: 1.15; margin: .8rem 0 .4rem; }
.subtitle { margin: 0 0 1.2rem; color: var(--soft); }
.moon { width: 64px; height: 64px; border-radius: 50%; background: var(--lit); }

.guest-banner {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: .65rem .85rem;
  margin-bottom: 1rem;
  font-size: .9rem;
  color: var(--soft);
}
.guest-banner strong { color: var(--ink); }
.guest-banner a { color: var(--lit); text-decoration: underline; }

.enter-form { display: grid; gap: .9rem; margin-bottom: 1rem; }
.enter-form label { display: grid; gap: .3rem; }
.code-input { text-transform: uppercase; }
.code-input::placeholder { text-transform: none; }

.bg-game { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
.bg-header { background: var(--sky); border-bottom: 1px solid var(--line); transition: background-color .8s; flex-shrink: 0; }
.bar, .village, .me-box, .lobby-box, .board-box, .log-box, .bg-footer {
  width: 100%;
  max-width: 54rem;
  margin-inline: auto;
  padding-inline: 1rem;
}
.bar { display: flex; align-items: center; gap: .75rem; padding-top: .4rem; }
.phase { font-size: 1.2rem; }
.clock { font-variant-numeric: tabular-nums; font-size: 1.2rem; }
.clock.low { color: var(--red); font-weight: 700; }
.spacer { flex: 1; }

.village {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(54px, 1fr));
  gap: .25rem;
  padding-block: .4rem .6rem;
}
.house {
  min-width: 0; min-height: 0; max-width: 7rem; justify-self: center; width: 100%;
  padding: .25rem .1rem; border: 2px solid transparent; background: none !important;
  display: grid; justify-items: center; font-size: .8rem; line-height: 1.35;
}
.house:disabled { opacity: 1 !important; }
.house svg { width: 44px; height: 44px; }
.house .wall { fill: var(--house); }
.house .window { fill: var(--off); transition: fill .6s; }
.house .num { fill: #fff; font: 700 11px system-ui, sans-serif; text-anchor: middle; }
.house.alive .window { fill: var(--lit); }
.house.out .wall { opacity: .45; }
.house.out .who { text-decoration: line-through; color: var(--soft); }
.house.speaking { background: var(--panel) !important; border-color: var(--lit); }
.house.can { border-color: var(--line); border-style: dashed; }
.house.picked { border: 2px solid var(--red); background: var(--panel) !important; }
.house span { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.house .tag { color: var(--soft); font-size: .75rem; white-space: normal; }
.house .tag.wolf { color: var(--red); }

.me-box { padding-block: .45rem; flex-shrink: 0; }
.me-box:empty { display: none; }
.me-box b { font-size: 1.05rem; }

.lobby-box { padding-block: .55rem; flex-shrink: 0; }
.games-bar { display: flex; gap: .5rem; margin-bottom: .55rem; align-items: center; }
.games-bar .on { background: var(--lit); border-color: var(--lit); color: var(--on-lit); font-weight: 700; }
.invite { display: flex; flex-wrap: wrap; align-items: center; gap: .6rem; }
.room-code { font-size: 1.35rem; letter-spacing: .08em; }
.hint-text { color: var(--soft); font-size: .9rem; }

.settings-box { margin-top: .4rem; max-height: 22dvh; overflow-y: auto; }
.settings-box summary, .agent-guide summary { cursor: pointer; }
.settings-form { display: flex; flex-wrap: wrap; gap: .6rem; margin-top: .6rem; align-items: end; }
.settings-form label { display: grid; font-size: .8rem; }
.settings-form input { width: 5.5rem; }

.board-box { display: grid; gap: 4px; padding-block: .3rem .6rem; flex-shrink: 0; }
.suit { display: grid; grid-template-columns: 1.4rem repeat(13, minmax(0, 1fr)); gap: 3px; align-items: center; }
.suit .icon { font-size: 1.1rem; }
.card { font-weight: 700; text-align: center; }
.suit .card { border-radius: 4px; border: 1px solid var(--line); font-size: .85rem; line-height: 1.7rem; color: var(--soft); }
.suit .empty { opacity: .45; font-weight: 400; }
.suit .down, .hand-box .card { background: #fff; border-color: #fff; color: #1c2740; }
.suit .down.red, .hand-box .card.red { color: #b3261e; }

.log-box {
  flex: 1 1 auto;
  min-height: 6rem;
  overflow-y: auto;
  list-style: none;
  margin-block: 0;
  padding-block: .5rem;
  overflow-wrap: anywhere;
}
.log-box li { padding: .2rem 0; }
.log-box .system { color: var(--soft); }
.log-box .cue { color: var(--ink); font-weight: 700; border-top: 1px solid var(--line); margin-top: .6rem; padding-top: .6rem; }
.log-box .private { background: var(--panel); border-radius: var(--radius); padding: .35rem .7rem; margin: .25rem 0; }
.log-box .from { font-weight: 700; margin-right: .5rem; }
.log-box .chan { color: var(--red); font-size: .85rem; margin-right: .4rem; }
.log-box .dead { color: var(--soft); }
.log-box pre, .agent-guide pre, .rules-text { white-space: pre-wrap; font: inherit; margin: .3rem 0; }

.agent-guide { margin-top: .5rem; color: var(--soft); overflow-wrap: anywhere; }

.takeover-box {
  background: var(--panel);
  border: 1px solid var(--lit);
  border-radius: var(--radius);
  padding: .75rem .9rem;
  margin-bottom: 1rem;
}
.takeover-title { margin: 0 0 .55rem; font-size: .9rem; color: var(--ink); }
.takeover-list { display: flex; flex-wrap: wrap; gap: .5rem; }
.takeover-btn {
  background: var(--lit) !important;
  border-color: var(--lit) !important;
  color: var(--on-lit) !important;
  font-weight: 700;
  font-size: .9rem;
}

.bg-footer {
  flex-shrink: 0;
  position: sticky;
  bottom: 0;
  z-index: 3;
  background: var(--ground);
  padding-block: .5rem calc(.5rem + env(safe-area-inset-bottom));
  display: grid;
  gap: .45rem;
  border-top: 1px solid var(--line);
}
.hand-wrap { display: grid; gap: .25rem; }
.hand-head { font-size: .78rem; color: var(--soft); }
.hand-box {
  display: flex;
  flex-wrap: wrap;
  gap: .3rem;
  max-height: 22dvh;
  overflow-y: auto;
  padding-top: 5px;
}
.hand-box .card { min-width: 38px; min-height: 36px; padding: .2rem .25rem; font-size: .9rem; }
.hand-box .card.usable { box-shadow: 0 0 0 2.5px var(--lit); }
.hand-box .card.picked { transform: translateY(-4px); background: var(--lit); }
.actions-box { display: flex; flex-wrap: wrap; gap: .45rem; align-items: center; }
.say-form { display: flex; gap: .45rem; }
.say-form input { flex: 1; min-width: 0; }

/* 手機版緊湊單屏排版：不需上下拉就能同時看牌桌、手牌與多行訊息 */
@media (max-width: 767px) {
  .bg-root { border-radius: 6px; line-height: 1.35; }
  .bar, .village, .me-box, .lobby-box, .board-box, .log-box, .bg-footer { padding-inline: .5rem; }
  .bar { gap: .4rem; padding-top: .2rem; }
  .phase, .clock { font-size: .95rem; }
  .bg-root button, .bg-root input { min-height: 32px; padding: .22rem .5rem; font-size: .84rem; }
  .bg-root button.link { padding: .15rem .3rem; min-height: 28px; }
  .village {
    display: flex;
    flex-wrap: nowrap;
    overflow-x: auto;
    gap: .2rem;
    padding-block: .15rem .2rem;
    -webkit-overflow-scrolling: touch;
  }
  .house { flex: 0 0 auto; width: 52px; font-size: .68rem; line-height: 1.15; padding: 2px 1px; }
  .house svg { width: 20px; height: 20px; }
  .house .tag { font-size: .62rem; }
  .me-box { padding-block: .18rem; font-size: .78rem; }
  .me-box b { font-size: .84rem; }
  .lobby-box { padding-block: .3rem; }
  .games-bar { margin-bottom: .3rem; }
  .invite { gap: .35rem; font-size: .8rem; }
  .room-code { font-size: 1.05rem; }
  .board-box { gap: 1.5px; padding-block: .15rem .22rem; }
  .suit { grid-template-columns: .95rem repeat(13, minmax(0, 1fr)); gap: 1.5px; }
  .suit .icon { font-size: .78rem; }
  .suit .card { font-size: .62rem; line-height: 1.15rem; border-radius: 2px; }
  .log-box { flex: 1 1 auto; min-height: 5.5rem; font-size: .82rem; padding-block: .25rem; }
  .log-box li { padding: .12rem 0; }
  .bg-footer {
    position: static;
    gap: .3rem;
    padding-block: .3rem calc(.3rem + env(safe-area-inset-bottom));
  }
  .hand-head { font-size: .7rem; }
  .hand-box {
    flex-wrap: nowrap;
    overflow-x: auto;
    max-height: none;
    gap: .25rem;
    padding: 4px 2px 2px;
    -webkit-overflow-scrolling: touch;
  }
  .hand-box .card { flex: 0 0 auto; min-width: 32px; min-height: 32px; padding: .15rem .22rem; font-size: .78rem; }
  .hand-box .card.usable { box-shadow: 0 0 0 2px var(--lit); }
  .hand-box .card.picked { transform: translateY(-3px); }
}

.rules-backdrop {
  position: fixed;
  inset: 0;
  z-index: 999;
  background: rgba(0, 0, 0, .6);
  display: grid;
  place-items: center;
  padding: 1rem;
}
.rules-dialog {
  background: var(--panel);
  color: var(--ink);
  border: 1px solid var(--line);
  border-radius: 12px;
  max-width: 40rem;
  width: 100%;
  max-height: 85dvh;
  padding: 1.25rem;
  display: flex;
  flex-direction: column;
  gap: .75rem;
}
.rules-dialog h2 { margin: 0; }
.rules-text { overflow-y: auto; flex: 1 1 auto; }
.rules-actions { display: flex; justify-content: flex-end; }
</style>
