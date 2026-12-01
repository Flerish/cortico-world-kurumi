/** 久留美 FX 模拟交易 World：游戏规则装配、面板数据接口、事件与工具。 */
import { fileURLToPath } from 'node:url';
import type {
  ToolDef, World, WorldWebUiDecl, WorldHost, WorldStreamSocket,
} from 'cortico/core/types.ts';
import { nowIso } from 'cortico/core/util.ts';
import type { Language } from 'cortico/core/language.ts';
import { kurumiConfigGroup, type KurumiConfigSection } from './config.ts';
import {
  Game, GAME_DEFAULTS, ABILITIES,
  type AbilityId, type DayOutcome, type GameOptions, type Speed,
} from './game.ts';
import type { Side } from './account.ts';

const ENV_PROMPT_FILE = fileURLToPath(new URL('./ENV_PROMPT.md', import.meta.url));

export interface KurumiWorldOptions {
  /** `worlds.kurumi` 的活引用。 */
  cfg: KurumiConfigSection;
  timezone: string;
}

/** 全部工具声明；define 里的 describe 与 tools() 都取它。 */
export const KURUMI_TOOL_DECLS: ReadonlyArray<Omit<ToolDef, 'handler'>> = [
  {
    name: 'kurumi_market',
    description: 'Read the virtual FX market: current price, recent candles and the day number.',
    tags: ['read'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { candles: { type: 'number', description: 'How many recent candles to show (1-30).' } },
      required: [],
    },
  },
  {
    name: 'kurumi_account',
    description: 'Read the trading account: cash, positions, unrealized P/L, equity, margin and margin level.',
    tags: ['read'],
    parameters: { type: 'object', additionalProperties: false, properties: {}, required: [] },
  },
  {
    name: 'kurumi_open',
    description: 'Open a leveraged position in the virtual market: long or short, with size and leverage.',
    tags: ['write'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        side: { type: 'string', enum: ['long', 'short'], description: 'long = buy, short = sell.' },
        size: { type: 'number', description: 'Notional position size in game units.' },
        leverage: { type: 'number', description: 'Leverage multiplier, up to the configured maximum.' },
      },
      required: ['side', 'size', 'leverage'],
    },
  },
  {
    name: 'kurumi_close',
    description: 'Close one position by its id, realizing its P/L into cash.',
    tags: ['write'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { id: { type: 'number', description: 'Position id from kurumi_account.' } },
      required: ['id'],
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
    description: 'Read the latest event forecast: which days are predicted up or down and its credibility.',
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
];

export class KurumiWorld implements World {
  readonly id = 'kurumi';

  private readonly game: Game;
  private host: WorldHost | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly sockets = new Set<WorldStreamSocket>();

  constructor(private readonly opts: KurumiWorldOptions) {
    const cfg = opts.cfg;
    const gameOpts: GameOptions = {
      ...GAME_DEFAULTS,
      startCash: cfg.startCash, targetEquity: cfg.targetEquity,
      maxLeverage: cfg.maxLeverage, maintenanceRate: cfg.maintenanceRate,
      liquidationRate: cfg.liquidationRate, reliefCash: cfg.reliefCash,
      startPrice: cfg.startPrice, volatility: cfg.volatility, drift: cfg.drift,
      seed: cfg.seed, baseDayMs: cfg.tickMs > 0 ? cfg.tickMs : GAME_DEFAULTS.baseDayMs,
    };
    this.game = new Game(gameOpts);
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
      this.speedTool(), this.bankTool(), this.forecastTool(), this.goalTool(),
    ];
  }

  webUi(language?: Language): WorldWebUiDecl {
    return {
      panels: [{
        id: 'game',
        title: language === 'en' ? 'Kurumi · FX' : '久留美 · FX 模拟交易',
        description: language === 'en'
          ? 'A local FX simulation: watch the candles, trade with leverage, take loans and study.'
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
      text: `模拟交易开盘：起始资金 ${this.opts.cfg.startCash}，目标 ${this.opts.cfg.targetEquity}，行情从 ${this.opts.cfg.startPrice} 开始。`,
    });
    this.restartTimer();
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
    const ms = this.game.dayIntervalMs;
    if (ms > 0) {
      this.timer = setInterval(() => { void this.advance(); }, ms);
    }
  }

  /** 推进一步行情并结算，按结果投递事件、广播面板。 */
  private async advance(): Promise<DayOutcome> {
    const outcome = this.game.advanceDay(nowIso(this.opts.timezone));
    await this.emitDay(outcome);
    if (this.game.isOver && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    return outcome;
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
        : o.forecast ? 'kurumi.forecast'
        : 'kurumi.candle';
      const trigger = o.bankrupt || o.won || o.outcome.liquidated.length > 0 || o.outcome.marginCall || o.forecast
        ? 'flush' : 'debounce';
      await host.pushEvent({
        type, ts: nowIso(this.opts.timezone), source: this.id,
        origin: 'internal', senderKey: this.id, text,
      }, { trigger });
    }
    this.broadcast();
  }

  private dayText(o: DayOutcome): string {
    const parts = [`第 ${o.day} 天收盘 ${o.price.toFixed(2)}`];
    parts.push(`净值 ${o.outcome.snapshot.equity.toFixed(2)}，保证金率 ${Number.isFinite(o.outcome.snapshot.marginLevel) ? o.outcome.snapshot.marginLevel.toFixed(3) : '无持仓'}`);
    if (o.negativeDays > 0) parts.push(`连续 ${o.negativeDays} 天负资产`);
    if (o.outcome.marginCall) parts.push('保证金不足，请补充或减仓。');
    if (o.outcome.liquidated.length > 0) parts.push(`${o.outcome.liquidated.length} 笔持仓被强制平仓。`);
    if (o.loanDue) parts.push('贷款到期未还。');
    if (o.forecast) parts.push(`事件预告：第 ${o.forecast.day} 天${o.forecast.direction === 'up' ? '上涨' : '下跌'}（可信度 ${(o.forecast.credibility * 100).toFixed(0)}%）。`);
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
    const g = this.game;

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
        const r = this.doOpen(String(arg.side), Number(arg.size), Number(arg.leverage));
        this.broadcast();
        return { ...r, state: this.panelSnapshot() };
      }
      case 'close': {
        const r = this.doClose(Number(arg.id));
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

  /** 面板视图：玩家可见的状态。 */
  private panelSnapshot(): unknown {
    const s = this.game.snapshot;
    return {
      ...s,
      abilities: s.abilities.map((a) => ({
        ...a,
        title: ABILITIES.find((d) => d.id === a.id)?.title ?? a.id,
        desc: ABILITIES.find((d) => d.id === a.id)?.desc ?? '',
      })),
      goal: this.opts.cfg.targetEquity,
      loanLimit: this.game.loanLimit,
      loanTerm: this.game.loanTerm,
      loanRate: this.game.loanRate,
      minLoanRate: this.game.minLoanRate,
      repaymentTotal: this.game.repaymentTotal(),
      credibility: this.game.credibility,
      bankruptLimit: this.game.bankruptLimit,
      dayIntervalMs: this.game.dayIntervalMs,
    };
  }

  // ── 工具实现 ────────────────────────────────────────────────────────────
  private doOpen(side: string, size: number, leverage: number) {
    try {
      const p = this.game.account.open(
        side as Side, size, leverage, this.game.market.price, nowIso(this.opts.timezone),
      );
      return { ok: true, message: `已开仓 #${p.id}：${p.side} ${p.size} @ ${p.openPrice.toFixed(2)}，${p.leverage}× 杠杆。` };
    } catch (e) {
      return { ok: false, message: `开仓失败：${(e as Error).message}` };
    }
  }

  private doClose(id: number) {
    try {
      const pnl = this.game.account.close(id, this.game.market.price);
      return { ok: true, message: `已平仓 #${id} @ ${this.game.market.price.toFixed(2)}，盈亏 ${pnl.toFixed(2)}。` };
    } catch (e) {
      return { ok: false, message: `平仓失败：${(e as Error).message}` };
    }
  }

  private marketTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[0]!,
      handler: async (args) => {
        const n = Math.min(30, Math.max(1, Number(args.candles) || 5));
        const recent = this.game.market.recent(n);
        const lines = recent.map((c) => `#${c.index} ${c.ts.slice(11, 19)} 开${c.open.toFixed(2)} 高${c.high.toFixed(2)} 低${c.low.toFixed(2)} 收${c.close.toFixed(2)}`);
        return `第 ${this.game.day} 天，当前价 ${this.game.market.price.toFixed(2)}。\n${lines.join('\n')}`;
      },
    };
  }

  private accountTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[1]!,
      handler: async () => {
        const g = this.game;
        const s = g.account.snapshot(g.market.price);
        const pos = s.positions.length
          ? s.positions.map((p) => `#${p.id} ${p.side} 仓位${p.size} 杠杆${p.leverage}× 开仓价${p.openPrice.toFixed(2)}`).join('\n')
          : '（无持仓）';
        const level = Number.isFinite(s.marginLevel) ? s.marginLevel.toFixed(3) : '无持仓';
        const loan = g.snapshot.loan;
        const loanText = loan ? `贷款 #${loan.id} 本金${loan.principal} 利率${(loan.rate * 100).toFixed(1)}% 第${loan.dueDay}天到期` : '无贷款';
        return `第 ${g.day} 天，现金 ${s.cash.toFixed(2)}，未实现 ${s.unrealized.toFixed(2)}，净值 ${s.equity.toFixed(2)}，保证金率 ${level}。\n${loanText}\n持仓：\n${pos}`;
      },
    };
  }

  private openTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[2]!,
      handler: async (args) => (await this.doOpen(String(args.side), Number(args.size), Number(args.leverage))).message,
    };
  }

  private closeTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[3]!,
      handler: async (args) => (await this.doClose(Number(args.id))).message,
    };
  }

  private speedTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[4]!,
      handler: async (args) => {
        const speed = Number(args.speed) as Speed;
        if (speed !== 0 && speed !== 1 && speed !== 2 && speed !== 5) return '速度只能是暂停、1、2 或 5。';
        this.game.setSpeed(speed);
        this.restartTimer();
        return `速度已设为${speed === 0 ? '暂停' : `${speed} 倍速`}。`;
      },
    };
  }

  private bankTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[5]!,
      handler: async (args) => {
        const g = this.game;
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
      ...KURUMI_TOOL_DECLS[6]!,
      handler: async () => {
        const f = this.game.snapshot.forecasts;
        if (!f.length) return '当前没有事件预告。';
        return f.map((x) => `第 ${x.day} 天预告${x.direction === 'up' ? '上涨' : '下跌'}，可信度 ${(x.credibility * 100).toFixed(0)}%。`).join('\n');
      },
    };
  }

  private goalTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[7]!,
      handler: async (args) => {
        if (this.game.phase !== 'won') return '还没有达到通关目标，或已经结束。';
        if (String(args.action) === 'finish') {
          this.game.finish();
          if (this.timer) { clearInterval(this.timer); this.timer = null; }
          this.broadcast();
          return '游戏结束。';
        }
        this.game.continueAfterWin();
        this.restartTimer();
        this.broadcast();
        return '继续游戏。';
      },
    };
  }
}
