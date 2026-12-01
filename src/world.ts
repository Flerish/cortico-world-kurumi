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
  /** 部署数据目录；存档写这里的 kurumi-save.json。 */
  dataDir: string;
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
        ability: { type: 'string', enum: ['credibility', 'loanLimit', 'loanTerm', 'interest', 'tolerance'], description: 'Ability id, for learn.' },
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
    description: 'Game session: read status, save, load the save, or start a new game (only on request).',
    tags: ['write'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['status', 'save', 'load', 'new'], description: 'The session action.' },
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

  hasSave(): boolean {
    return existsSync(this.savePath());
  }

  /** 写存档：游戏存在且未结束时落盘。 */
  private persist(): { ok: boolean; message: string } {
    if (!this.game) return { ok: false, message: '还没有开局，没有可存的内容。' };
    if (this.game.isOver) return { ok: false, message: '游戏已结束，不需要存档。' };
    try {
      writeFileSync(this.savePath(), this.game.serialize(), 'utf8');
      return { ok: true, message: `已存档（第 ${this.game.day} 天）。` };
    } catch (e) {
      return { ok: false, message: `存档失败：${(e as Error).message}` };
    }
  }

  private loadSave(): { ok: boolean; message: string } {
    try {
      const raw = readFileSync(this.savePath(), 'utf8');
      this.game = Game.deserialize(raw, this.gameOptions());
      this.menuMode = false;
      this.restartTimer();
      this.broadcast();
      return { ok: true, message: `已读取存档：第 ${this.game.day} 天，净值 ${this.equity().toFixed(2)}。` };
    } catch (e) {
      return { ok: false, message: `读档失败：${(e as Error).message}` };
    }
  }

  private newGame(): { ok: boolean; message: string } {
    const seed = (Date.now() % 1_000_000) | 1;
    this.game = new Game({ ...this.gameOptions(), seed });
    this.menuMode = false;
    this.restartTimer();
    this.broadcast();
    return { ok: true, message: `新开局：起始资金 ${this.game.opts.startCash}，目标 ${this.game.opts.targetEquity}。已自动存档。` };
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

  /** 推进一步行情并结算，按结果投递事件、自动存档、广播面板。 */
  private async advance(): Promise<void> {
    if (!this.game) return;
    if (this.game.isOver || this.game.phase === 'won') return; // 结束/待选择的局面不推进
    const outcome = this.game.advanceDay(nowIso(this.opts.timezone));
    await this.emitDay(outcome);
    this.persist();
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
    if (o.won) parts.push(`已达目标 ${this.opts.cfg.targetEquity}，通关！可选择结束或继续。`);
    if (o.bankrupt) parts.push(o.bankruptReason === 'loan' ? '贷款逾期，破产，游戏结束。' : '连续负资产，破产，游戏结束。');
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
      const r = this.newGame();
      this.persist();
      return { ...r, state: this.panelSnapshot() };
    }
    if (action === 'loadGame') {
      const r = this.hasSave() ? this.loadSave() : { ok: false, message: '还没有存档。' };
      return { ...r, state: this.panelSnapshot() };
    }
    if (action === 'saveGame') {
      const r = this.persist();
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
        this.persist();
        this.broadcast();
        return { ...r, state: this.panelSnapshot() };
      }
      case 'addTo': {
        const r = this.doAddTo(Number(arg.id), Number(arg.size));
        this.persist();
        this.broadcast();
        return { ...r, state: this.panelSnapshot() };
      }
      case 'close': {
        const r = this.doClose(Number(arg.id), arg.size != null ? Number(arg.size) : undefined);
        this.persist();
        this.broadcast();
        return { ...r, state: this.panelSnapshot() };
      }
      case 'setExit': {
        const r = this.doSetExit(Number(arg.id), arg.tp, arg.sl);
        this.persist();
        this.broadcast();
        return { ...r, state: this.panelSnapshot() };
      }
      case 'order': {
        const r = this.doOrder(arg);
        this.persist();
        this.broadcast();
        return { ...r, state: this.panelSnapshot() };
      }
      case 'borrow': {
        const r = g.borrow(Number(arg.amount));
        this.persist();
        this.broadcast();
        return { ...r, state: this.panelSnapshot() };
      }
      case 'repay': {
        const r = g.repay();
        this.persist();
        this.broadcast();
        return { ...r, state: this.panelSnapshot() };
      }
      case 'learn': {
        const r = g.learn(String(arg.ability) as AbilityId);
        this.persist();
        this.broadcast();
        return { ...r, state: this.panelSnapshot() };
      }
      case 'quote': {
        return g.loanQuote(Number(arg.amount));
      }
      case 'finish': {
        g.finish();
        if (this.timer) { clearInterval(this.timer); this.timer = null; }
        this.persist();
        this.broadcast();
        return this.panelSnapshot();
      }
      case 'continue': {
        g.continueAfterWin();
        this.restartTimer();
        this.persist();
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

  /** 面板视图：主菜单或完整游戏状态。 */
  private panelSnapshot(): unknown {
    if (!this.game || this.menuMode) {
      const hasActive = this.game !== null && !this.game.isOver;
      return { screen: 'menu' as const, hasSave: this.hasSave(), hasActive };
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
      hasSave: this.hasSave(),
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
          this.persist();
          this.broadcast();
          return '游戏结束。';
        }
        g.continueAfterWin();
        this.restartTimer();
        this.persist();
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
        if (action === 'status') {
          if (!this.game) return `主菜单待机：${this.hasSave() ? '有存档，可读档继续。' : '没有存档，可开新游戏。'}`;
          const g = this.game;
          return `第 ${g.day} 天，阶段 ${g.phase}，净值 ${this.equity().toFixed(2)}，${this.hasSave() ? '有存档' : '无存档'}。`;
        }
        if (action === 'save') return this.persist().message;
        if (action === 'load') return this.hasSave() ? this.loadSave().message : '还没有存档。';
        if (action === 'new') return this.newGame().message;
        return '未知会话操作。';
      },
    };
  }
}
