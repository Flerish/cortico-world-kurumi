/** 久留美 FX 模拟交易 World：游戏规则装配、面板数据接口、事件与工具、存档。 */
import { join } from 'node:path';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type {
  ToolDef, World, WorldWebUiDecl, WorldHost, WorldStreamSocket,
} from 'cortico/core/types.ts';
import { nowIso } from 'cortico/core/util.ts';
import type { Language } from 'cortico/core/language.ts';
import { kurumiConfigGroup, KURUMI_DEFAULTS, type KurumiConfigSection } from './config.ts';
import {
  Game, GAME_DEFAULTS, ABILITIES,
  type AbilityId, type DayOutcome, type GameOptions, type Speed,
} from './game.ts';
import { SYMBOLS, symbolDef } from './market.ts';
import type { Side } from './account.ts';

const ENV_PROMPT_FILE = fileURLToPath(new URL('./ENV_PROMPT.md', import.meta.url));

export interface KurumiWorldOptions {
  /** `worlds.kurumi` 的活引用。 */
  cfg: KurumiConfigSection;
  timezone: string;
  /** 部署数据目录；存档写这里的 kurumi-saves.json。 */
  dataDir: string;
}

/** 自动存档槽位号（面板显示为「自动存档」，按配置间隔自动覆盖写入）。 */
const AUTO_SLOT = 0;
/** 手动存档位数量（槽位 1-3，玩家手动保存）。 */
const MANUAL_SLOTS = 9;
/** 存档文件里的总槽位数 = 1 自动 + 3 手动。 */
const SAVE_SLOTS = 1 + MANUAL_SLOTS;

/** 单个存档位内容：元数据 + 完整对局序列化。 */
interface SlotEntry {
  day: number;
  equity: number;
  savedAt: string;
  data: string;
}

/** 存档文件结构：定长槽位数组，null 为空位。 */
interface SaveStore {
  version: 1;
  slots: Array<SlotEntry | null>;
}

/** 面板/工具用的存档位摘要。 */
export interface SlotMeta {
  slot: number;
  day: number;
  equity: number;
  savedAt: string;
}

/** 全部工具声明；define 里的 describe 与 tools() 都取它。 */
export const KURUMI_TOOL_DECLS: ReadonlyArray<Omit<ToolDef, 'handler'>> = [
  {
    name: 'kurumi_market',
    description: 'Read the virtual FX market: per-symbol prices, spread, swap, regime and recent candles.',
    tags: ['read'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        symbol: { type: 'string', enum: SYMBOLS.map((s) => s.id) as Array<string>, description: 'Symbol id; omit for a summary of all symbols.' },
        candles: { type: 'number', description: 'How many recent candles to show (1-30).' },
      },
      required: [],
    },
  },
  {
    name: 'kurumi_account',
    description: 'Read the trading account: cash, positions with per-symbol P/L, pending orders, equity and margin.',
    tags: ['read'],
    parameters: { type: 'object', additionalProperties: false, properties: {}, required: [] },
  },
  {
    name: 'kurumi_open',
    description: 'Open a leveraged position on a symbol: long or short, with size, leverage and optional take-profit / stop-loss.',
    tags: ['write'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        symbol: { type: 'string', enum: SYMBOLS.map((s) => s.id) as Array<string>, description: 'Symbol id.' },
        side: { type: 'string', enum: ['long', 'short'], description: 'long = buy, short = sell.' },
        size: { type: 'number', description: 'Notional position size in game units.' },
        leverage: { type: 'number', description: 'Leverage multiplier, up to the configured maximum.' },
        tp: { type: 'number', description: 'Optional take-profit trigger price (mid).' },
        sl: { type: 'number', description: 'Optional stop-loss trigger price (mid).' },
      },
      required: ['symbol', 'side', 'size', 'leverage'],
    },
  },
  {
    name: 'kurumi_close',
    description: 'Close a position by id, fully or partially, realizing its P/L into cash.',
    tags: ['write'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'number', description: 'Position id from kurumi_account.' },
        size: { type: 'number', description: 'Optional partial size; omit to close everything.' },
      },
      required: ['id'],
    },
  },
  {
    name: 'kurumi_orders',
    description: 'Pending orders: place a limit or stop order, cancel one, or list them.',
    tags: ['write'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['place', 'cancel', 'list'], description: 'The order action.' },
        kind: { type: 'string', enum: ['limit', 'stop'], description: 'limit fills at a better price; stop fills on a breakout. For place.' },
        symbol: { type: 'string', enum: SYMBOLS.map((s) => s.id) as Array<string>, description: 'Symbol id. For place.' },
        side: { type: 'string', enum: ['long', 'short'], description: 'For place.' },
        size: { type: 'number', description: 'For place.' },
        leverage: { type: 'number', description: 'For place.' },
        price: { type: 'number', description: 'Trigger price (mid). For place.' },
        id: { type: 'number', description: 'Order id. For cancel.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'kurumi_speed',
    description: 'Set the game speed: pause, 1x, 2x or 5x. One day takes 10 seconds at 1x.',
    tags: ['write'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { speed: { type: 'number', enum: [0, 1, 2, 5], description: '0=pause, 1=1x, 2=2x, 5=5x.' } },
      required: ['speed'],
    },
  },
  {
    name: 'kurumi_bank',
    description: 'Bank: quote a loan, borrow, repay, or learn an ability that improves the game.',
    tags: ['write'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['quote', 'borrow', 'repay', 'learn', 'abilities'], description: 'The banking action.' },
        amount: { type: 'number', description: 'Loan amount, for quote or borrow.' },
        ability: { type: 'string', enum: ['credibility', 'loanLimit', 'loanTerm', 'interest', 'tolerance', 'quant', 'riskCtrl', 'macro', 'swapOpt', 'leverageMastery'], description: 'Ability id, for learn.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'kurumi_forecast',
    description: 'Read event forecasts (predicted direction with credibility) and announced news (gap next day, direction unknown).',
    tags: ['read'],
    parameters: { type: 'object', additionalProperties: false, properties: {}, required: [] },
  },
  {
    name: 'kurumi_goal',
    description: 'After reaching the goal, finish the game or keep playing.',
    tags: ['write'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { action: { type: 'string', enum: ['finish', 'continue'], description: 'finish ends the game; continue keeps playing.' } },
      required: ['action'],
    },
  },
  {
    name: 'kurumi_game',
    description: 'Game session: read status, save, load a slot, or start a new game (only on request). Autosave slot 0 is written every N days (configurable); manual slots 1-9 only count when saved explicitly.',
    tags: ['write'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['status', 'save', 'load', 'new'], description: 'The session action.' },
        slot: { type: 'number', description: '0 = autosave slot (load only), 1-9 = manual slots. For save omit to use the bound slot or first empty; for load omit to pick the first used slot.' },
        mode: { type: 'string', enum: ['standard', 'survival'], description: 'Game mode, for new. standard = chase the target; survival (洪福齐天) = pay a growing tribute every 7 days or lose.' },
      },
      required: ['action'],
    },
  },
];

export class KurumiWorld implements World {
  readonly id = 'kurumi';

  private game: Game | null = null;
  private host: WorldHost | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly sockets = new Set<WorldStreamSocket>();
  /** 面板是否停在主菜单（游戏可以同时在后台挂着）。 */
  private menuMode = true;
  /** 当前对局绑定在哪个手动存档位（1-3）；null = 开局后还没保存过。 */
  private activeSlot: number | null = null;
  /** 自动存档位里放的是不是当前对局的档（开局后首次自动存档起为 true）。 */
  private autoSaved = false;

  constructor(private readonly opts: KurumiWorldOptions) {}

  /** 配置 → 游戏参数（每次开局/读档现取，配置变化即生效）。 */
  private gameOptions(): GameOptions {
    const cfg = this.opts.cfg;
    return {
      ...GAME_DEFAULTS,
      startCash: cfg.startCash, targetEquity: cfg.targetEquity,
      maxLeverage: cfg.maxLeverage, maintenanceRate: cfg.maintenanceRate,
      liquidationRate: cfg.liquidationRate, reliefCash: cfg.reliefCash,
      seed: cfg.seed, baseDayMs: cfg.tickMs > 0 ? cfg.tickMs : GAME_DEFAULTS.baseDayMs,
      newsChance: cfg.newsChance,
    };
  }

  private savePath(): string {
    return join(this.opts.dataDir, 'kurumi-save.json');
  }

  private savesPath(): string {
    return join(this.opts.dataDir, 'kurumi-saves.json');
  }

  /** 读存档文件；槽位数不足时补齐；首次遇到旧单档 kurumi-save.json 时迁移为自动存档位。 */
  private readStore(): SaveStore {
    const p = this.savesPath();
    if (existsSync(p)) {
      try {
        const raw = JSON.parse(readFileSync(p, 'utf8')) as SaveStore;
        if (Array.isArray(raw.slots)) {
          while (raw.slots.length < SAVE_SLOTS) raw.slots.push(null);
          return raw;
        }
      } catch { /* 坏文件当作空库重建 */ }
    }
    const legacy = this.savePath();
    if (existsSync(legacy)) {
      try {
        const data = readFileSync(legacy, 'utf8');
        const slots: Array<SlotEntry | null> = new Array(SAVE_SLOTS).fill(null);
        slots[AUTO_SLOT] = this.entryFrom(data, new Date().toISOString()); // 旧档迁入自动存档位
        const store: SaveStore = { version: 1, slots };
        try { writeFileSync(p, JSON.stringify(store), 'utf8'); } catch { /* 写失败下次再迁 */ }
        return store;
      } catch { /* 旧档读不动就当作空库 */ }
    }
    return { version: 1, slots: new Array(SAVE_SLOTS).fill(null) };
  }

  private writeStore(store: SaveStore): void {
    writeFileSync(this.savesPath(), JSON.stringify(store), 'utf8');
  }

  /** 从一段对局序列化构造存档位条目（含快照净值）。 */
  private entryFrom(data: string, savedAt: string): SlotEntry {
    const g = Game.deserialize(data, this.gameOptions());
    const equity = g.account.snapshot(g.prices()).equity;
    return { day: g.day, equity, savedAt, data };
  }

  /** 各存档位摘要：0 = 自动存档，1-9 = 手动位；空位为 null。 */
  listSaves(): Array<SlotMeta | null> {
    return this.readStore().slots.map((s, i) => s
      ? { slot: i, day: s.day, equity: s.equity, savedAt: s.savedAt }
      : null);
  }

  hasSave(): boolean {
    return this.readStore().slots.some(Boolean);
  }

  /** 第一个空的手动槽位（1-3）；满则 null。 */
  private firstEmptySlot(): number | null {
    for (let i = 1; i <= MANUAL_SLOTS; i++) {
      if (!this.readStore().slots[i]) return i;
    }
    return null;
  }

  /** 从当前对局构造一个存档条目（自动档与手动档共用）。 */
  private buildEntry(): SlotEntry {
    return {
      day: this.game!.day,
      equity: this.equity(),
      savedAt: nowIso(this.opts.timezone),
      data: this.game!.serialize(),
    };
  }

  /** 手动存档：写指定手动位（缺省=当前绑定位或第一个空位）。槽位 0 是自动档，不能手动写。 */
  private saveToSlot(slot: number | undefined): { ok: boolean; message: string } {
    if (!this.game) return { ok: false, message: '还没有开局，没有可存的内容。' };
    if (this.game.isOver) return { ok: false, message: '游戏已结束，不需要存档。' };
    if (slot === AUTO_SLOT) return { ok: false, message: '槽位 0 是自动存档，会按间隔自动覆盖，请选手动存档位 1-9。' };
    const n = slot != null && Number.isInteger(slot) && slot >= 1 && slot <= MANUAL_SLOTS
      ? Math.floor(slot)
      : (this.activeSlot ?? this.firstEmptySlot() ?? 1);
    const entry = this.buildEntry();
    const store = this.readStore();
    store.slots[n] = entry;
    try {
      this.writeStore(store);
    } catch (e) {
      return { ok: false, message: `存档失败：${(e as Error).message}` };
    }
    this.activeSlot = n;
    return { ok: true, message: `已保存到存档位 ${n}（第 ${entry.day} 天，净值 ${entry.equity.toFixed(2)}）。` };
  }

  /** 自动存档：无条件覆盖槽位 0，由推进逻辑按配置间隔调用。 */
  private autoPersist(): void {
    if (!this.game || this.game.isOver) return;
    const store = this.readStore();
    store.slots[AUTO_SLOT] = this.buildEntry();
    try {
      this.writeStore(store);
      this.autoSaved = true;
    } catch { /* 自动档写失败不打扰对局，下次再试 */ }
  }

  /** 读指定槽位：0 = 自动存档，1-3 = 手动位；缺省 = 自动档优先，其次第一个手动位。 */
  private loadSlot(slot: number | undefined): { ok: boolean; message: string } {
    const store = this.readStore();
    let n: number;
    if (slot != null && Number.isInteger(slot) && slot >= AUTO_SLOT && slot <= MANUAL_SLOTS) {
      n = Math.floor(slot);
    } else {
      const first = store.slots.findIndex((s) => s);
      if (first < 0) return { ok: false, message: '还没有存档。' };
      n = first;
    }
    const entry = store.slots[n];
    if (!entry) return { ok: false, message: n === AUTO_SLOT ? '自动存档位是空的。' : `存档位 ${n} 是空的。` };
    try {
      this.game = Game.deserialize(entry.data, this.gameOptions());
      this.menuMode = false;
      if (n === AUTO_SLOT) {
        this.autoSaved = true; // 这份自动档现在属于本对局
        this.activeSlot = null;
      } else {
        this.activeSlot = n;
        this.autoSaved = false;
      }
      this.restartTimer();
      this.broadcast();
      const label = n === AUTO_SLOT ? '自动存档' : `存档位 ${n}`;
      return { ok: true, message: `已读取${label}：第 ${this.game.day} 天，净值 ${entry.equity.toFixed(2)}。` };
    } catch (e) {
      return { ok: false, message: `读档失败：${(e as Error).message}` };
    }
  }

  /** 当前对局结束时作废它占用的存档位（自动档与手动位都清；结算已定，没有再读回来的意义）。 */
  private clearGameSaves(): void {
    const store = this.readStore();
    let dirty = false;
    if (this.activeSlot != null && store.slots[this.activeSlot]) {
      store.slots[this.activeSlot] = null;
      dirty = true;
    }
    if (this.autoSaved && store.slots[AUTO_SLOT]) {
      store.slots[AUTO_SLOT] = null;
      dirty = true;
    }
    if (dirty) {
      try { this.writeStore(store); } catch { /* 写失败也只是残留死档 */ }
    }
    this.activeSlot = null;
    this.autoSaved = false;
  }

  private newGame(mode: 'standard' | 'survival' = 'standard'): { ok: boolean; message: string } {
    const seed = (Date.now() % 1_000_000) | 1;
    this.game = new Game({ ...this.gameOptions(), seed, mode });
    this.menuMode = false;
    this.activeSlot = null; // 手动位不计入，保存了才作数
    this.autoSaved = false;
    this.restartTimer();
    this.broadcast();
    const interval = Math.max(0, Math.floor(this.opts.cfg.autoSaveDays ?? 1));
    const autoNote = interval > 0
      ? `每 ${interval} 天自动存档一次`
      : '自动存档已关闭';
    const modeNote = mode === 'survival'
      ? `洪福齐天（生存模式）：第 ${this.game.opts.survivalEvery} 天起每 ${this.game.opts.survivalEvery} 天上贡一期，首期 ${this.game.tributeFor(1)}，逐期递增 ${Math.round(this.game.opts.survivalGrowth * 100)}%，缴不上当场出局。`
      : `目标 ${this.game.opts.targetEquity}。`;
    return { ok: true, message: `新开局：起始资金 ${this.game.opts.startCash}。${modeNote}${autoNote}（存自动位）；手动存档位 1-9 只有保存了才作数。` };
  }

  private equity(): number {
    if (!this.game) return 0;
    return this.game.account.snapshot(this.game.prices()).equity;
  }

  envPromptVars(): Record<string, string> {
    return {
      'kurumi.startCash': String(this.opts.cfg.startCash),
      'kurumi.targetEquity': String(this.opts.cfg.targetEquity),
      'kurumi.maxLeverage': String(this.opts.cfg.maxLeverage),
    };
  }

  tools(): ToolDef[] {
    return [
      this.marketTool(), this.accountTool(), this.openTool(), this.closeTool(),
      this.ordersTool(), this.speedTool(), this.bankTool(), this.forecastTool(),
      this.goalTool(), this.gameTool(),
    ];
  }

  webUi(language?: Language): WorldWebUiDecl {
    return {
      panels: [{
        id: 'game',
        title: language === 'en' ? 'Kurumi · FX' : '久留美 · FX 模拟交易',
        description: language === 'en'
          ? 'A local FX simulation: watch candles, trade with leverage, take loans and study.'
          : '本地 FX 模拟盘：看盘、杠杆交易、银行贷款与学习，均用游戏内数字。',
        getMethods: ['state'],
      }],
      invoke: (panel, method, args) => this.handleInvoke(panel, method, args),
      stream: (panel, socket) => this.handleStream(panel, socket),
      config: [kurumiConfigGroup(language ?? 'zh')],
      promptDocs: [
        {
          key: 'worlds.kurumi.envPrompt',
          title: '久留美 · 环境提示词',
          description: '模拟交易 World 进 system 前缀的那一段。',
          path: ENV_PROMPT_FILE,
          role: 'envPrompt',
          vars: [
            { name: 'kurumi.startCash', description: '起始资金。' },
            { name: 'kurumi.targetEquity', description: '通关目标。' },
            { name: 'kurumi.maxLeverage', description: '最大杠杆。' },
          ],
        },
      ],
    };
  }

  async start(host: WorldHost): Promise<void> {
    this.host = host;
    await host.pushEvent({
      type: 'kurumi.started',
      ts: nowIso(this.opts.timezone),
      source: this.id,
      origin: 'internal',
      senderKey: this.id,
      text: this.hasSave()
        ? '模拟交易已挂载：检测到存档，可在面板「再接再厉」读取继续。'
        : '模拟交易已挂载：在面板「放手一搏」开一局新游戏。',
    });
    // 有存档不自动读——主菜单由玩家决定。没有开局时定时器不动。
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const s of this.sockets) s.close();
    this.sockets.clear();
    this.host = null;
  }

  /** 按当前速度重建定时器。 */
  private restartTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!this.game) return;
    const ms = this.game.dayIntervalMs;
    if (ms > 0 && !this.game.isOver && this.game.phase !== 'won') {
      this.timer = setInterval(() => { void this.advance(); }, ms);
    }
  }

  /** 推进一步行情并结算，按结果投递事件、按间隔写自动存档、广播面板。手动位不自动写。 */
  private async advance(): Promise<void> {
    if (!this.game) return;
    if (this.game.isOver || this.game.phase === 'won') return; // 结束/待选择的局面不推进
    const outcome = this.game.advanceDay(nowIso(this.opts.timezone));
    await this.emitDay(outcome);
    if (this.game.isOver) {
      this.clearGameSaves(); // 对局结束，它的自动档与手动位作废
    } else {
      const interval = Math.max(0, Math.floor(this.opts.cfg.autoSaveDays ?? 1));
      if (interval > 0 && this.game.day > 0 && this.game.day % interval === 0) this.autoPersist();
    }
    if (this.game.isOver || this.game.phase !== 'running') this.restartTimer();
  }

  /** 把一天的结果推给事件流和面板。 */
  private async emitDay(o: DayOutcome): Promise<void> {
    const text = this.dayText(o);
    const host = this.host;
    if (host) {
      const type = o.bankrupt ? 'kurumi.bankrupt'
        : o.won ? 'kurumi.won'
        : o.outcome.liquidated.length > 0 ? 'kurumi.liquidation'
        : o.outcome.marginCall ? 'kurumi.margin_call'
        : o.news ? 'kurumi.news'
        : o.forecast ? 'kurumi.forecast'
        : 'kurumi.candle';
      const trigger = o.bankrupt || o.won || o.outcome.liquidated.length > 0 || o.outcome.marginCall || o.forecast || o.news
        ? 'flush' : 'debounce';
      await host.pushEvent({
        type, ts: nowIso(this.opts.timezone), source: this.id,
        origin: 'internal', senderKey: this.id, text,
      }, { trigger });
    }
    this.broadcast();
  }

  private dayText(o: DayOutcome): string {
    const parts = [`第 ${o.day} 天收盘`];
    for (const s of SYMBOLS) {
      parts.push(`${s.label} ${o.prices[s.id]?.toFixed(s.startPrice < 10 ? 4 : 2) ?? '?'}`);
    }
    parts.push(`净值 ${o.outcome.snapshot.equity.toFixed(2)}`);
    if (o.negativeDays > 0) parts.push(`连续 ${o.negativeDays} 天负资产`);
    if (o.outcome.marginCall) parts.push('保证金不足，请补充或减仓。');
    if (o.outcome.liquidated.length > 0) parts.push(`${o.outcome.liquidated.length} 笔持仓被强制平仓。`);
    for (const f of o.outcome.fills) parts.push(`挂单成交 #${f.order.id} ${f.order.side} ${f.order.size} @ ${f.fillPrice.toFixed(4)}。`);
    for (const r of o.outcome.rejected) parts.push(`挂单 #${r.order.id} 因保证金不足撤销。`);
    for (const e of o.outcome.exits) parts.push(`${e.reason === 'tp' ? '止盈' : '止损'}触发：#${e.position.id} @ ${e.price.toFixed(4)}，盈亏 ${e.pnl.toFixed(2)}。`);
    const swapTotal = o.outcome.swaps.reduce((sum, s) => sum + s.amount, 0);
    if (Math.abs(swapTotal) > 0.0001) parts.push(`隔夜利息 ${swapTotal >= 0 ? '+' : ''}${swapTotal.toFixed(2)}。`);
    if (o.newsHit) parts.push(`昨天的「${o.newsHit.announcement.title}」落地，${symbolDef(o.newsHit.announcement.symbol).label} 实际${o.newsHit.actual === 'up' ? '大涨' : '大跌'}。`);
    if (o.forecast) parts.push(`事件预告：${symbolDef(o.forecast.symbol).label} 第 ${o.forecast.day} 天${o.forecast.direction === 'up' ? '上涨' : '下跌'}（可信度 ${(o.forecast.credibility * 100).toFixed(0)}%）。`);
    if (o.news) parts.push(`突发新闻：明天「${o.news.title}」将冲击 ${symbolDef(o.news.symbol).label}，波动约 ±${(o.news.magnitude * 100).toFixed(1)}%，方向未知。`);
    for (const r of o.resolved) parts.push(`第 ${r.forecast.day} 天预告${r.hit ? '命中' : '落空'}（实际${r.actual === 'up' ? '涨' : '跌'}）。`);
    if (o.tribute) {
      parts.push(o.tribute.paid
        ? `洪福齐天第 ${o.tribute.week} 期上贡已缴 ${o.tribute.amount}，下一期要缴 ${this.game?.nextTribute?.amount ?? '?'}。`
        : `洪福齐天第 ${o.tribute.week} 期上贡 ${o.tribute.amount} 缴不上，出局。`);
    }
    if (o.won) parts.push(`已达目标 ${this.opts.cfg.targetEquity}，通关！可选择结束或继续。`);
    if (o.bankrupt) {
      parts.push(o.bankruptReason === 'loan' ? '贷款逾期，破产，游戏结束。'
        : o.bankruptReason === 'tribute' ? '上贡缴不上，游戏结束。'
        : '连续负资产，破产，游戏结束。');
    }
    return parts.join('；') + '。';
  }

  // ── 面板数据面 ──────────────────────────────────────────────────────────
  private async handleInvoke(panel: string, method: string, args: unknown[]): Promise<unknown> {
    if (panel !== 'game') throw new Error(`unknown panel ${panel}`);
    if (method === 'state') return this.panelSnapshot();
    if (method !== 'action') throw new Error(`unknown method ${method}`);
    const arg = (args[0] ?? {}) as Record<string, unknown>;
    const action = String(arg.action ?? '');

    // 主菜单动作在无游戏时也可用。
    if (action === 'newGame') {
      const mode = arg.mode === 'survival' ? 'survival' : 'standard';
      const r = this.newGame(mode);
      return { ...r, state: this.panelSnapshot() };
    }
    if (action === 'loadGame') {
      const r = this.loadSlot(arg.slot != null ? Number(arg.slot) : undefined);
      return { ...r, state: this.panelSnapshot() };
    }
    if (action === 'saveGame') {
      const r = this.saveToSlot(arg.slot != null ? Number(arg.slot) : undefined);
      return { ...r, state: this.panelSnapshot() };
    }
    if (action === 'toMenu') {
      this.menuMode = true;
      // 主菜单期间对局挂起不推进，返回对局时按原速恢复。
      if (this.timer) { clearInterval(this.timer); this.timer = null; }
      this.broadcast();
      return { ok: true, state: this.panelSnapshot() };
    }
    if (action === 'resume') {
      this.menuMode = false;
      this.restartTimer();
      this.broadcast();
      return { ok: true, state: this.panelSnapshot() };
    }

    const g = this.game;
    if (!g) throw new Error('还没有开局：请先在主菜单开新游戏或读档。');

    switch (action) {
      case 'speed': {
        const speed = Number(arg.speed) as Speed;
        if (speed !== 0 && speed !== 1 && speed !== 2 && speed !== 5) throw new Error('速度只能是暂停、1、2 或 5。');
        g.setSpeed(speed);
        this.restartTimer();
        return this.panelSnapshot();
      }
      case 'tick': {
        await this.advance();
        return this.panelSnapshot();
      }
      case 'open': {
        const r = this.doOpen(
          String(arg.symbol), String(arg.side), Number(arg.size), Number(arg.leverage),
          arg.tp != null && Number(arg.tp) > 0 ? Number(arg.tp) : null,
          arg.sl != null && Number(arg.sl) > 0 ? Number(arg.sl) : null,
        );
        this.broadcast();
        return { ...r, state: this.panelSnapshot() };
      }
      case 'addTo': {
        const r = this.doAddTo(Number(arg.id), Number(arg.size));
        this.broadcast();
        return { ...r, state: this.panelSnapshot() };
      }
      case 'close': {
        const r = this.doClose(Number(arg.id), arg.size != null ? Number(arg.size) : undefined);
        this.broadcast();
        return { ...r, state: this.panelSnapshot() };
      }
      case 'setExit': {
        const r = this.doSetExit(Number(arg.id), arg.tp, arg.sl);
        this.broadcast();
        return { ...r, state: this.panelSnapshot() };
      }
      case 'order': {
        const r = this.doOrder(arg);
        this.broadcast();
        return { ...r, state: this.panelSnapshot() };
      }
      case 'borrow': {
        const r = g.borrow(Number(arg.amount));
        this.broadcast();
        return { ...r, state: this.panelSnapshot() };
      }
      case 'repay': {
        const r = g.repay();
        this.broadcast();
        return { ...r, state: this.panelSnapshot() };
      }
      case 'learn': {
        const r = g.learn(String(arg.ability) as AbilityId);
        this.broadcast();
        return { ...r, state: this.panelSnapshot() };
      }
      case 'quote': {
        return g.loanQuote(Number(arg.amount));
      }
      case 'finish': {
        g.finish();
        if (this.timer) { clearInterval(this.timer); this.timer = null; }
        this.clearGameSaves(); // 收手结算，自动档与手动位作废
        this.broadcast();
        return this.panelSnapshot();
      }
      case 'continue': {
        g.continueAfterWin();
        this.restartTimer();
        this.broadcast();
        return this.panelSnapshot();
      }
      default:
        throw new Error(`unknown action ${action}`);
    }
  }

  private handleStream(_panel: string, socket: WorldStreamSocket): void {
    this.sockets.add(socket);
    socket.onClose(() => this.sockets.delete(socket));
    socket.send(JSON.stringify(this.panelSnapshot()));
  }

  private broadcast(): void {
    if (!this.sockets.size) return;
    const frame = JSON.stringify(this.panelSnapshot());
    for (const socket of this.sockets) socket.send(frame);
  }

  /** 面板视图：主菜单或完整游戏状态。存档摘要每次快照只读一次盘。 */
  private panelSnapshot(): unknown {
    const saves = this.listSaves();
    if (!this.game || this.menuMode) {
      const hasActive = this.game !== null && !this.game.isOver;
      return {
        screen: 'menu' as const,
        hasSave: saves.some(Boolean),
        hasActive,
        saves,
      };
    }
    const g = this.game;
    const s = g.snapshot;
    const prices = g.prices();
    return {
      ...s,
      screen: 'game' as const,
      symbols: SYMBOLS.map((def) => ({
        id: def.id, label: def.label,
        price: prices[def.id]!.mid,
        buy: prices[def.id]!.buy,
        sell: prices[def.id]!.sell,
        spreadRate: def.spreadRate,
        swapLong: def.swapLong,
        swapShort: def.swapShort,
        regime: g.market.get(def.id).regimeLabel,
      })),
      candlesBy: Object.fromEntries(
        g.market.all().map((m) => [m.def.id, m.history.slice(-60).map((c) => ({ open: c.open, high: c.high, low: c.low, close: c.close }))]),
      ),
      abilities: s.abilities.map((a) => {
        const def = ABILITIES.find((d) => d.id === a.id);
        return {
          ...a,
          title: def?.title ?? a.id,
          desc: def?.desc ?? '',
          maxLevel: def?.maxLevel ?? 0,
          baseCost: def?.baseCost ?? 0,
        };
      }),
      goal: this.opts.cfg.targetEquity,
      loanLimit: g.loanLimit,
      loanTerm: g.loanTerm,
      loanRate: g.loanRate,
      minLoanRate: g.minLoanRate,
      repaymentTotal: g.repaymentTotal(),
      credibility: g.credibility,
      bankruptLimit: g.bankruptLimit,
      dayIntervalMs: g.dayIntervalMs,
      hasSave: saves.some(Boolean),
      savedSlot: this.activeSlot,
      saves,
    };
  }

  // ── 工具实现 ────────────────────────────────────────────────────────────
  private requireGame(): Game {
    if (!this.game) throw new Error('还没有开局：请玩家先在面板主菜单开新游戏或读档。');
    return this.game;
  }

  private doOpen(symbol: string, side: string, size: number, leverage: number, tp: number | null, sl: number | null) {
    try {
      const g = this.requireGame();
      const id = g.open(symbol, side as Side, size, leverage, tp, sl);
      const p = g.account.positions.find((x) => x.id === id)!;
      return { ok: true, message: `已开仓 #${id}：${symbolDef(symbol).label} ${p.side} ${p.size} @ ${p.openPrice.toFixed(4)}，${p.leverage}× 杠杆${tp ? `，止盈 ${tp}` : ''}${sl ? `，止损 ${sl}` : ''}。` };
    } catch (e) {
      return { ok: false, message: `开仓失败：${(e as Error).message}` };
    }
  }

  private doAddTo(id: number, size: number) {
    try {
      const g = this.requireGame();
      g.addTo(id, size);
      const p = g.account.positions.find((x) => x.id === id)!;
      return { ok: true, message: `已加仓 #${id}，现仓位 ${p.size}，均价 ${p.openPrice.toFixed(4)}。` };
    } catch (e) {
      return { ok: false, message: `加仓失败：${(e as Error).message}` };
    }
  }

  private doClose(id: number, size?: number) {
    try {
      const g = this.requireGame();
      const p = g.account.positions.find((x) => x.id === id);
      const sym = p ? symbolDef(p.symbol).label : '';
      const pnl = g.close(id, size);
      return { ok: true, message: `已平仓 ${sym} #${id}${size != null ? `（部分 ${size}）` : ''}，盈亏 ${pnl.toFixed(2)}。` };
    } catch (e) {
      return { ok: false, message: `平仓失败：${(e as Error).message}` };
    }
  }

  private doSetExit(id: number, tp: unknown, sl: unknown) {
    try {
      const g = this.requireGame();
      const p = g.account.setExit(
        id,
        tp != null && Number(tp) > 0 ? Number(tp) : null,
        sl != null && Number(sl) > 0 ? Number(sl) : null,
      );
      return { ok: true, message: `#${id} 已设置：止盈 ${p.tp ?? '无'}，止损 ${p.sl ?? '无'}。` };
    } catch (e) {
      return { ok: false, message: `设置失败：${(e as Error).message}` };
    }
  }

  private doOrder(arg: Record<string, unknown>) {
    try {
      const g = this.requireGame();
      // 面板传 op（外层 action 已被占用），工具传 action。
      const op = String(arg.op ?? arg.action ?? 'list');
      if (op === 'list') {
        const os = g.account.orders;
        if (!os.length) return { ok: true, message: '当前没有挂单。' };
        return { ok: true, message: os.map((o) => `#${o.id} ${o.symbol} ${o.kind === 'limit' ? '限价' : '止损'} ${o.side} ${o.size} ${o.leverage}× @ ${o.price}`).join('\n') };
      }
      if (op === 'cancel') {
        const o = g.account.cancelOrder(Number(arg.id));
        return { ok: true, message: `已撤销挂单 #${o.id}。` };
      }
      const id = g.placeOrder(
        String(arg.symbol), String(arg.side) as Side, String(arg.kind) as 'limit' | 'stop',
        Number(arg.size), Number(arg.leverage), Number(arg.price),
      );
      return { ok: true, message: `已挂单 #${id}：${arg.kind === 'limit' ? '限价' : '止损'} ${arg.side} ${arg.size} ${arg.leverage}× @ ${arg.price}。` };
    } catch (e) {
      return { ok: false, message: `挂单操作失败：${(e as Error).message}` };
    }
  }

  private marketTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[0]!,
      handler: async (args) => {
        const g = this.requireGame();
        const n = Math.min(30, Math.max(1, Number(args.candles) || 5));
        const symbol = args.symbol ? String(args.symbol) : null;
        if (symbol) {
          const m = g.market.get(symbol);
          const lines = m.history.slice(-n).map((c) => `#${c.index} 开${c.open.toFixed(4)} 高${c.high.toFixed(4)} 低${c.low.toFixed(4)} 收${c.close.toFixed(4)}`);
          return `${m.def.label}（${m.regimeLabel}市）：现价 ${m.price.toFixed(4)}，买 ${m.buyPrice.toFixed(4)} / 卖 ${m.sellPrice.toFixed(4)}，点差 ${(m.def.spreadRate * 100).toFixed(2)}%，隔夜利息 多${(m.def.swapLong * 100).toFixed(3)}%/空${(m.def.swapShort * 100).toFixed(3)}%每天。\n${lines.join('\n')}`;
        }
        const lines = g.market.all().map((m) => {
          const px = g.prices()[m.def.id]!;
          return `${m.def.label} ${m.regimeLabel}市：现价 ${px.mid.toFixed(4)}（买 ${px.buy.toFixed(4)} / 卖 ${px.sell.toFixed(4)}）`;
        });
        return `第 ${g.day} 天。\n${lines.join('\n')}`;
      },
    };
  }

  private accountTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[1]!,
      handler: async () => {
        const g = this.requireGame();
        const s = g.account.snapshot(g.prices());
        const pos = s.positions.length
          ? s.positions.map((p) => `#${p.id} ${p.symbol} ${p.side} 仓位${p.size} 杠杆${p.leverage}× 开仓价${p.openPrice.toFixed(4)}${p.tp ? ` 止盈${p.tp}` : ''}${p.sl ? ` 止损${p.sl}` : ''}`).join('\n')
          : '（无持仓）';
        const os = s.orders.length
          ? s.orders.map((o) => `#${o.id} ${o.symbol} ${o.kind} ${o.side} ${o.size} ${o.leverage}× @ ${o.price}`).join('\n')
          : '（无挂单）';
        const level = Number.isFinite(s.marginLevel) ? s.marginLevel.toFixed(3) : '无持仓';
        const loan = g.snapshot.loan;
        const loanText = loan ? `贷款 #${loan.id} 本金${loan.principal} 利率${(loan.rate * 100).toFixed(1)}% 第${loan.dueDay}天到期` : '无贷款';
        return `第 ${g.day} 天，现金 ${s.cash.toFixed(2)}，未实现 ${s.unrealized.toFixed(2)}，净值 ${s.equity.toFixed(2)}，保证金率 ${level}。\n${loanText}\n持仓：\n${pos}\n挂单：\n${os}`;
      },
    };
  }

  private openTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[2]!,
      handler: async (args) => (await Promise.resolve(this.doOpen(
        String(args.symbol), String(args.side), Number(args.size), Number(args.leverage),
        args.tp != null && Number(args.tp) > 0 ? Number(args.tp) : null,
        args.sl != null && Number(args.sl) > 0 ? Number(args.sl) : null,
      ))).message,
    };
  }

  private closeTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[3]!,
      handler: async (args) => this.doClose(Number(args.id), args.size != null ? Number(args.size) : undefined).message,
    };
  }

  private ordersTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[4]!,
      handler: async (args) => this.doOrder(args as Record<string, unknown>).message,
    };
  }

  private speedTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[5]!,
      handler: async (args) => {
        const speed = Number(args.speed) as Speed;
        if (speed !== 0 && speed !== 1 && speed !== 2 && speed !== 5) return '速度只能是暂停、1、2 或 5。';
        const g = this.requireGame();
        g.setSpeed(speed);
        this.restartTimer();
        return `速度已设为${speed === 0 ? '暂停' : `${speed} 倍速`}。`;
      },
    };
  }

  private bankTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[6]!,
      handler: async (args) => {
        const g = this.requireGame();
        const action = String(args.action);
        if (action === 'abilities') {
          return ABILITIES.map((a) => `${a.id} ${a.title} Lv${g.level(a.id)}/${a.maxLevel} 下一级 ${a.baseCost * (g.level(a.id) + 1)}：${a.desc}`).join('\n');
        }
        if (action === 'quote') {
          const q = g.loanQuote(Number(args.amount));
          return q.ok ? q.message : `报价失败：${q.message}`;
        }
        if (action === 'borrow') return g.borrow(Number(args.amount)).message;
        if (action === 'repay') return g.repay().message;
        if (action === 'learn') return g.learn(String(args.ability) as AbilityId).message;
        return '未知银行操作。';
      },
    };
  }

  private forecastTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[7]!,
      handler: async () => {
        const g = this.requireGame();
        const fs = g.snapshot.forecasts;
        const news = g.activeNews;
        const parts: string[] = [];
        parts.push(fs.length
          ? fs.map((x) => `${symbolDef(x.symbol).label} 第 ${x.day} 天预告${x.direction === 'up' ? '上涨' : '下跌'}，可信度 ${(x.credibility * 100).toFixed(0)}%。`).join('\n')
          : '当前没有事件预告。');
        if (news.length) {
          parts.push(`待落地新闻：${news.map((n) => `第 ${n.day} 天「${n.title}」冲击 ${n.label}，波动约 ±${(n.magnitude * 100).toFixed(1)}%，方向未知`).join('；')}。`);
        }
        return parts.join('\n');
      },
    };
  }

  private goalTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[8]!,
      handler: async (args) => {
        const g = this.requireGame();
        if (g.phase !== 'won') return '还没有达到通关目标，或已经结束。';
        if (String(args.action) === 'finish') {
          g.finish();
          if (this.timer) { clearInterval(this.timer); this.timer = null; }
          this.clearGameSaves(); // 收手结算，自动档与手动位作废
          this.broadcast();
          return '游戏结束。';
        }
        g.continueAfterWin();
        this.restartTimer();
        this.broadcast();
        return '继续游戏。';
      },
    };
  }

  private gameTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[9]!,
      handler: async (args) => {
        const action = String(args.action);
        const slotArg = args.slot != null ? Number(args.slot) : undefined;
        if (action === 'status') {
          if (!this.game) return `主菜单待机：${this.hasSave() ? '有存档，可读档继续。' : '没有存档，可开新游戏。'}`;
          const g = this.game;
          const saved = this.activeSlot != null ? `存档位 ${this.activeSlot}` : '尚未保存';
          const tribute = g.nextTribute ? `，第 ${g.nextTribute.day} 天要缴上贡 ${g.nextTribute.amount}` : '';
          return `第 ${g.day} 天（${g.opts.mode === 'survival' ? '生存模式·洪福齐天' : '标准模式'}），阶段 ${g.phase}，净值 ${this.equity().toFixed(2)}，${saved}${tribute}。`;
        }
        if (action === 'save') return this.saveToSlot(slotArg).message;
        if (action === 'load') return this.loadSlot(slotArg).message;
        if (action === 'new') return this.newGame(args.mode === 'survival' ? 'survival' : 'standard').message;
        return '未知会话操作。';
      },
    };
  }
}
