/**
 * 久留美游戏状态机：日推进、速度、破产、贷款、事件预告、学习。
 * 纯逻辑，不依赖 Cortico 框架；随机源可注入，便于测试复现。
 * 所有金额都是游戏内数字，可为负，不接真实市场。
 */
import { Account, type AccountOptions, type Side, type TickOutcome } from './account.ts';
import { Market } from './market.ts';

export type Speed = 0 | 1 | 2 | 5;
export type Phase = 'running' | 'won' | 'over';

export interface Loan {
  id: number;
  principal: number;
  /** 总利息（按本金的比例，如 0.3 表示借 100 还 130）。 */
  rate: number;
  dueDay: number;
}

export interface Forecast {
  id: number;
  issuedDay: number;
  /** 预告哪一天（当前日 + 偏移）。 */
  day: number;
  direction: 'up' | 'down';
  /** 这条预告的可信度，0-1。 */
  credibility: number;
  /** 内部真值：预告是否正确；用于事件结束后核对，不直接给玩家看。 */
  correct: boolean;
}

/** 银行事件：降息 / 提额 / 延期。只对事件期间新办的贷款生效，存量贷款锁定不变。 */
export type BankEventKind = 'rateDown' | 'limitUp' | 'termUp';

export interface BankEvent {
  id: number;
  kind: BankEventKind;
  title: string;
  desc: string;
  issuedDay: number;
  /** 事件持续到哪一天（含）。 */
  untilDay: number;
  /** 效果强度：降息为百分点（0.01=1点），提额为比例（0.2=20%），延期为天数。 */
  value: number;
}

/** 面板展示用的银行事件（去掉内部真值）。 */
export interface BankEventView {
  id: number;
  kind: BankEventKind;
  title: string;
  desc: string;
  issuedDay: number;
  untilDay: number;
}

export type AbilityId = 'credibility' | 'loanLimit' | 'loanTerm' | 'interest' | 'tolerance';

export interface Ability {
  id: AbilityId;
  level: number;
}

export interface GameOptions extends AccountOptions {
  startPrice: number;
  volatility: number;
  drift: number;
  seed: number;
  /** 一天的基准毫秒数；实际间隔 = baseDayMs / speed。 */
  baseDayMs: number;
  /** 事件基础概率。 */
  eventChance: number;
  /** 未触发时每天叠加的概率。 */
  eventStep: number;
  /** 事件可信度下限与上限。 */
  minCredibility: number;
  maxCredibility: number;
  /** 贷款基准额度与基准利率（借最少时的利率）。 */
  baseLoanLimit: number;
  baseLoanRate: number;
  /** 借满额度时的利率（下限）。 */
  minLoanRate: number;
  baseLoanTerm: number;
  /** 银行事件概率，与走向事件独立掷骰。 */
  bankEventChance: number;
  /** 银行事件持续天数。 */
  bankEventDays: number;
  /** 连续多少天净资产为负判破产。 */
  bankruptDays: number;
}

export const GAME_DEFAULTS: GameOptions = {
  startCash: 300000,
  targetEquity: 20000000,
  maxLeverage: 25,
  maintenanceRate: 0.05,
  liquidationRate: 0.02,
  reliefCash: 100000,
  startPrice: 100,
  volatility: 0.02,
  drift: 0,
  seed: 20260101,
  baseDayMs: 10000,
  eventChance: 0.05,
  eventStep: 0.05,
  minCredibility: 0.6,
  maxCredibility: 0.9,
  baseLoanLimit: 200000,
  baseLoanRate: 0.1,
  minLoanRate: 0.05,
  baseLoanTerm: 7,
  bankEventChance: 0.08,
  bankEventDays: 3,
  bankruptDays: 5,
};

/** 每天推进的结果，World 据此决定推什么事件。 */
export interface DayOutcome {
  day: number;
  price: number;
  outcome: TickOutcome;
  negativeDays: number;
  bankrupt: boolean;
  bankruptReason: 'negative' | 'loan' | null;
  won: boolean;
  loanDue: boolean;
  forecast: Forecast | null;
  bankEvent: BankEvent | null;
  /** 今天兑现的旧预告（用于核对展示）。 */
  resolved: Array<{ forecast: Forecast; actual: 'up' | 'down'; hit: boolean }>;
}

/** 能力定义：价格、上限、以及每级效果。 */
export interface AbilityDef {
  id: AbilityId;
  title: string;
  desc: string;
  baseCost: number;
  maxLevel: number;
}

export const ABILITIES: readonly AbilityDef[] = [
  { id: 'credibility', title: '研读财报', desc: '事件预告可信度 +5%（上限 90%）', baseCost: 200000, maxLevel: 6 },
  { id: 'loanLimit', title: '信用养成', desc: '贷款额度 +20%', baseCost: 300000, maxLevel: 10 },
  { id: 'loanTerm', title: '银行关系', desc: '还款期限 +1 天', baseCost: 400000, maxLevel: 7 },
  { id: 'interest', title: '议价技巧', desc: '贷款利率 -1 个百分点（最低 5%）', baseCost: 350000, maxLevel: 8 },
  { id: 'tolerance', title: '风险准备', desc: '破产容忍天数 +1', baseCost: 500000, maxLevel: 5 },
];

/** 银行事件的三种模板，触发时随机取一种。 */
export const BANK_EVENTS: ReadonlyArray<{
  kind: BankEventKind; title: string; desc: string; value: number;
}> = [
  { kind: 'rateDown', title: '银行降息', desc: '新贷款利息 -1 个百分点', value: 0.01 },
  { kind: 'limitUp', title: '额度上调', desc: '新贷款额度 +20%', value: 0.2 },
  { kind: 'termUp', title: '期限放宽', desc: '新贷款还款期 +1 天', value: 1 },
];

/** 一份可存档的快照。 */
export interface GameState {
  day: number;
  phase: Phase;
  speed: Speed;
  cash: number;
  positions: ReturnType<Account['snapshot']>['positions'];
  negativeDays: number;
  loan: Loan | null;
  eventChance: number;
  abilities: Ability[];
  forecasts: Forecast[];
  bankEvents: BankEvent[];
  candles: Array<{ open: number; high: number; low: number; close: number }>;
  price: number;
  wonKeptPlaying: boolean;
}

export class Game {
  readonly opts: GameOptions;
  readonly market: Market;
  readonly account: Account;
  private readonly rng: () => number;

  day = 0;
  phase: Phase = 'running';
  speed: Speed = 1;
  private negativeDays = 0;
  private loan: Loan | null = null;
  private nextLoanId = 1;
  private nextForecastId = 1;
  private chance: number;
  private abilities = new Map<AbilityId, number>();
  private forecasts: Forecast[] = [];
  private bankEvents: BankEvent[] = [];
  private nextBankEventId = 1;
  private wonKeptPlaying = false;
  private lastOutcome: DayOutcome | null = null;

  constructor(opts: GameOptions = GAME_DEFAULTS, rng: () => number = Math.random) {
    this.opts = opts;
    this.rng = rng;
    this.market = new Market({
      seed: opts.seed, startPrice: opts.startPrice,
      volatility: opts.volatility, drift: opts.drift,
    });
    this.account = new Account(opts);
    this.chance = opts.eventChance;
  }

  // ── 能力派生值 ──────────────────────────────────────────────────────────
  level(id: AbilityId): number {
    return this.abilities.get(id) ?? 0;
  }

  get credibility(): number {
    return Math.min(this.opts.maxCredibility, this.opts.minCredibility + this.level('credibility') * 0.05);
  }

  /** 当前生效的银行事件（含利好，过期自动排除）。 */
  get activeBankEvents(): BankEvent[] {
    return this.bankEvents.filter((e) => e.untilDay >= this.day);
  }

  private bankBonus(kind: BankEventKind): number {
    return this.activeBankEvents.filter((e) => e.kind === kind).reduce((sum, e) => sum + e.value, 0);
  }

  get loanLimit(): number {
    const base = this.opts.baseLoanLimit * (1 + this.level('loanLimit') * 0.2);
    return Math.round(base * (1 + this.bankBonus('limitUp')));
  }

  get loanTerm(): number {
    return this.opts.baseLoanTerm + this.level('loanTerm') + this.bankBonus('termUp');
  }

  /** 借最少时的利率（含议价能力与降息事件），面板展示用。 */
  get loanRate(): number {
    const cut = this.level('interest') * 0.01 + this.bankBonus('rateDown');
    return Math.max(this.opts.minLoanRate, this.opts.baseLoanRate - cut);
  }

  /** 借满额度时的利率（下限）。 */
  get minLoanRate(): number {
    return this.opts.minLoanRate;
  }

  /**
   * 借得越多利率越低：按借款额占额度的比例，在 [minLoanRate, loanRate] 间线性插值。
   * 借满 = 5%，借最少 = 10%（能力/事件下调后最高相应降低）。
   */
  rateFor(amount: number): number {
    const ratio = Math.min(1, Math.max(0, amount / this.loanLimit));
    return this.loanRate - (this.loanRate - this.opts.minLoanRate) * ratio;
  }

  get bankruptLimit(): number {
    return this.opts.bankruptDays + this.level('tolerance');
  }

  /** 学习一项能力：花钱升级，等级越高越贵。 */
  learn(id: AbilityId): { ok: boolean; level: number; cost: number; message: string } {
    const def = ABILITIES.find((a) => a.id === id);
    if (!def) return { ok: false, level: this.level(id), cost: 0, message: '没有这项能力。' };
    if (this.phase !== 'running') return { ok: false, level: this.level(id), cost: 0, message: '游戏已结束。' };
    const lv = this.level(id);
    if (lv >= def.maxLevel) return { ok: false, level: lv, cost: 0, message: `${def.title}已达上限。` };
    const cost = def.baseCost * (lv + 1);
    if (this.account.cash < cost) return { ok: false, level: lv, cost, message: `资金不足，需要 ${cost}。` };
    this.account.cash -= cost;
    this.abilities.set(id, lv + 1);
    return { ok: true, level: lv + 1, cost, message: `${def.title}升到 ${lv + 1} 级，花费 ${cost}。` };
  }

  // ── 银行 ────────────────────────────────────────────────────────────────
  /** 借得越多利率越低：按额度比例在 5%–10% 间线性过渡。 */
  loanQuote(amount: number): { ok: boolean; rate: number; dueDay: number; total: number; message: string } {
    if (this.phase !== 'running') return { ok: false, rate: 0, dueDay: 0, total: 0, message: '游戏已结束。' };
    if (this.loan) return { ok: false, rate: 0, dueDay: 0, total: 0, message: '还有未还清的贷款，不能再借。' };
    if (!Number.isFinite(amount) || amount <= 0) return { ok: false, rate: 0, dueDay: 0, total: 0, message: '借款额必须是正数。' };
    if (amount > this.loanLimit) return { ok: false, rate: 0, dueDay: 0, total: 0, message: `超出额度，最多借 ${this.loanLimit}。` };
    const rate = this.rateFor(amount);
    const dueDay = this.day + this.loanTerm;
    const total = amount * (1 + rate);
    return {
      ok: true, rate, dueDay, total,
      message: `借 ${amount}，利息 ${(rate * 100).toFixed(1)}%，到期应还 ${total.toFixed(2)}，第 ${dueDay} 天到期。`,
    };
  }

  /** 当前贷款的应还总计（本金 + 利息）。贷款条件在借出时锁定，不受后续事件影响。 */
  repaymentTotal(): number | null {
    return this.loan ? this.loan.principal * (1 + this.loan.rate) : null;
  }

  borrow(amount: number): { ok: boolean; message: string } {
    const q = this.loanQuote(amount);
    if (!q.ok) return { ok: false, message: q.message };
    this.loan = { id: this.nextLoanId++, principal: amount, rate: q.rate, dueDay: q.dueDay };
    this.account.cash += amount;
    return { ok: true, message: `已到账 ${amount}，${q.message} 当前现金 ${this.account.cash.toFixed(2)}。` };
  }

  /** 还款：本金 + 利息；可提前还。 */
  repay(): { ok: boolean; message: string } {
    if (!this.loan) return { ok: false, message: '没有待还的贷款。' };
    const total = this.loan.principal * (1 + this.loan.rate);
    if (this.account.cash < total) return { ok: false, message: `现金不足，需要 ${total.toFixed(2)}（含利息）。` };
    this.account.cash -= total;
    const done = this.loan;
    this.loan = null;
    return { ok: true, message: `已还清贷款 #${done.id}，共 ${total.toFixed(2)}。` };
  }

  // ── 事件 ────────────────────────────────────────────────────────────────
  /**
   * 走向预告：未触发则概率叠加，触发后回落到基础值。
   * 与银行事件各自独立掷骰，互不干扰。
   */
  private rollForecast(): Forecast | null {
    if (this.rng() < this.chance) {
      this.chance = this.opts.eventChance;
    } else {
      this.chance = Math.min(1, this.chance + this.opts.eventStep);
      return null;
    }
    const span = 1 + Math.floor(this.rng() * 3); // 1-3 天
    const future = this.market.peek(span);
    const credibility = this.credibility;
    const accurate = this.rng() < credibility;
    const forecasts: Forecast[] = [];
    for (let i = 0; i < future.length; i++) {
      const c = future[i]!;
      const real: 'up' | 'down' = c.close >= c.open ? 'up' : 'down';
      const shown: 'up' | 'down' = accurate ? real : (real === 'up' ? 'down' : 'up');
      forecasts.push({
        id: this.nextForecastId++, issuedDay: this.day,
        day: this.day + i + 1, direction: shown,
        credibility, correct: accurate,
      });
    }
    this.forecasts.push(...forecasts);
    return forecasts[0] ?? null;
  }

  /** 银行事件：固定概率，无叠加。只影响事件期间新办的贷款。 */
  private rollBankEvent(): BankEvent | null {
    if (this.rng() >= this.opts.bankEventChance) return null;
    const template = BANK_EVENTS[Math.floor(this.rng() * BANK_EVENTS.length)]!;
    const event: BankEvent = {
      id: this.nextBankEventId++, kind: template.kind,
      title: template.title, desc: template.desc, value: template.value,
      issuedDay: this.day, untilDay: this.day + this.opts.bankEventDays - 1,
    };
    this.bankEvents.push(event);
    return event;
  }

  /** 结算到期的旧预告：只核对方向，不改变行情。 */
  private resolveForecasts(price: number, prevPrice: number): DayOutcome['resolved'] {
    const actual: 'up' | 'down' = price >= prevPrice ? 'up' : 'down';
    const due = this.forecasts.filter((f) => f.day === this.day);
    const out: DayOutcome['resolved'] = [];
    for (const f of due) {
      out.push({ forecast: f, actual, hit: f.direction === actual });
    }
    if (out.length) this.forecasts = this.forecasts.filter((f) => f.day !== this.day);
    return out;
  }

  // ── 日推进 ──────────────────────────────────────────────────────────────
  /** 推进一天。返回这一天发生的一切，World 据此推事件。 */
  advanceDay(nowIso: string): DayOutcome {
    const prevPrice = this.market.price;
    const candle = this.market.tick(nowIso);
    this.day += 1;

    const outcome = this.account.settle(candle.close);
    const equity = this.account.snapshot(candle.close).equity;
    this.negativeDays = equity < 0 ? this.negativeDays + 1 : 0;

    let bankruptReason: DayOutcome['bankruptReason'] = null;
    let loanDue = false;
    if (this.loan && this.day >= this.loan.dueDay && this.loan) {
      loanDue = true;
      bankruptReason = 'loan';
    } else if (this.negativeDays >= this.bankruptLimit) {
      bankruptReason = 'negative';
    }

    const resolved = this.resolveForecasts(candle.close, prevPrice);
    let forecast: Forecast | null = null;
    let bankEvent: BankEvent | null = null;
    if (!bankruptReason) {
      forecast = this.rollForecast();
      bankEvent = this.rollBankEvent(); // 与走向预告独立计算
    }

    // 破产优先：同一天既达标又破产时按破产处理，不弹通关选择。
    // won 只在首次达标那天为真，避免继续玩后天天报通关。
    const won = outcome.won && bankruptReason === null && !this.wonKeptPlaying && this.phase === 'running';
    if (bankruptReason) this.phase = 'over';
    else if (won && !this.wonKeptPlaying && this.phase === 'running') {
      this.phase = 'won'; // 停在这里等玩家选结束还是继续
    }

    const result: DayOutcome = {
      day: this.day, price: candle.close, outcome,
      negativeDays: this.negativeDays,
      bankrupt: bankruptReason !== null, bankruptReason,
      won, loanDue, forecast, bankEvent, resolved,
    };
    this.lastOutcome = result;
    return result;
  }

  /** 通关后选择：结束游戏或继续玩。 */
  finish(): void {
    this.phase = 'over';
  }

  continueAfterWin(): void {
    if (this.phase !== 'won') return;
    this.phase = 'running';
    this.wonKeptPlaying = true;
  }

  setSpeed(speed: Speed): void {
    this.speed = speed;
  }

  get dayIntervalMs(): number {
    return this.speed === 0 ? 0 : Math.round(this.opts.baseDayMs / this.speed);
  }

  get isOver(): boolean {
    return this.phase === 'over';
  }

  get snapshot(): GameState {
    const snap = this.account.snapshot(this.market.price);
    return {
      day: this.day, phase: this.phase, speed: this.speed,
      cash: snap.cash, positions: snap.positions as GameState['positions'],
      negativeDays: this.negativeDays,
      loan: this.loan ? { ...this.loan } : null,
      eventChance: this.chance,
      abilities: ABILITIES.map((a) => ({ id: a.id, level: this.level(a.id) })),
      forecasts: this.forecasts.map((f) => ({ ...f })),
      bankEvents: this.activeBankEvents.map((e) => ({ ...e })),
      candles: this.market.history.map((c) => ({ open: c.open, high: c.high, low: c.low, close: c.close })),
      price: this.market.price,
      wonKeptPlaying: this.wonKeptPlaying,
    };
  }
}
