/**
 * 久留美游戏状态机：日推进、速度、破产、贷款、走向预告、银行事件、新闻跳空、
 * 权益曲线、存档序列化。纯逻辑，不依赖 Cortico 框架。
 * 随机源内置 xorshift（可存档复现）；测试可注入自定义 rng（不可存档）。
 * 所有金额都是游戏内数字，可为负，不接真实市场。
 */
import { Account, type AccountOptions, type Prices, type Side, type TickOutcome } from './account.ts';
import { Market, Rng, SYMBOLS, symbolDef } from './market.ts';

export type Speed = 0 | 1 | 2 | 5;
export type Phase = 'running' | 'won' | 'over';
/** 游戏怎么结束的：连续负资产破产 / 贷款逾期破产 / 达标后主动收手。 */
/** 游戏模式：标准（冲 2000 万）或生存（洪福齐天，定期上贡，还不上即终局）。 */
export type GameMode = 'standard' | 'survival';

export type OverReason = 'negative' | 'loan' | 'tribute' | 'finished' | null;

export interface Loan {
  id: number;
  principal: number;
  /** 总利息（按本金的比例，如 0.3 表示借 100 还 130）。 */
  rate: number;
  dueDay: number;
}

export interface Forecast {
  id: number;
  symbol: string;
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

/**
 * 新闻事件：今天宣布、明天跳空。方向与幅度在宣布时已定但不对玩家公开，
 * 玩家可以赌方向提前布局——这正是非农行情的玩法。
 */
export interface NewsAnnouncement {
  id: number;
  symbol: string;
  title: string;
  /** 影响的日号（宣布日的下一天）。 */
  day: number;
  /** 跳空幅度（比例，如 0.025 = ±2.5%）。 */
  magnitude: number;
  /** 内部真值方向，不进面板快照。 */
  direction: 'up' | 'down';
}

/** 新闻模板：宣布时随机取标题。 */
export const NEWS_TITLES: readonly string[] = [
  '非农数据公布', '央行利率决议', '通胀数据超预期', '地缘突发消息', '就业数据公布',
];

export type AbilityId = 'credibility' | 'loanLimit' | 'loanTerm' | 'interest' | 'tolerance'
  | 'quant' | 'riskCtrl' | 'macro' | 'swapOpt' | 'leverageMastery';

export interface Ability {
  id: AbilityId;
  level: number;
}

export interface GameOptions extends AccountOptions {
  /** 随机种子，同一种子可复现同一段行情。 */
  seed: number;
  /** 一天的基准毫秒数；实际间隔 = baseDayMs / speed。 */
  baseDayMs: number;
  /** 走向事件基础概率。 */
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
  /** 新闻事件概率（宣布后次日跳空），与另外两类事件独立。 */
  newsChance: number;
  /** 连续多少天净资产为负判破产。 */
  bankruptDays: number;
  /** 游戏模式：standard 冲目标，survival 定期上贡（洪福齐天）。 */
  mode: GameMode;
  /** 生存模式：每多少天缴一次上贡。 */
  survivalEvery: number;
  /** 生存模式：第一期上贡金额。 */
  survivalBase: number;
  /** 生存模式：每期上贡的增幅（比例）。 */
  survivalGrowth: number;
}

export const GAME_DEFAULTS: GameOptions = {
  startCash: 300000,
  targetEquity: 20000000,
  maxLeverage: 200,
  maintenanceRate: 0.05,
  liquidationRate: 0.02,
  reliefCash: 100000,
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
  newsChance: 0.05,
  bankruptDays: 5,
  mode: 'standard',
  survivalEvery: 7,
  survivalBase: 50000,
  survivalGrowth: 0.4,
};

/** 每天推进的结果，World 据此决定推什么事件。 */
export interface DayOutcome {
  day: number;
  /** 各品种收盘中间价。 */
  prices: Record<string, number>;
  outcome: TickOutcome;
  negativeDays: number;
  bankrupt: boolean;
  bankruptReason: 'negative' | 'loan' | 'tribute' | null;
  won: boolean;
  loanDue: boolean;
  /** 今天新出的走向预告（任一品种）。 */
  forecast: Forecast | null;
  bankEvent: BankEvent | null;
  /** 今天宣布的新闻（次日跳空）。 */
  news: NewsAnnouncement | null;
  /** 今天兑现的旧预告（用于核对展示）。 */
  resolved: Array<{ forecast: Forecast; actual: 'up' | 'down'; hit: boolean }>;
  /** 今天到期的新闻跳空实际结果。 */
  newsHit: { announcement: NewsAnnouncement; actual: 'up' | 'down' } | null;
  /** 生存模式：今天到期的上贡（paid=false 表示缴不上、当场出局）。 */
  tribute: { day: number; week: number; amount: number; paid: boolean } | null;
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
  // ── 科技类 ──
  { id: 'quant', title: '量化建模', desc: '买卖点差收窄 8%（每级，满级收窄四成）', baseCost: 250000, maxLevel: 5 },
  { id: 'riskCtrl', title: '风控算法', desc: '追缴线 -0.5%、强平线 -0.2%（每级）', baseCost: 450000, maxLevel: 4 },
  { id: 'macro', title: '宏观研究', desc: '走向预告出现概率 +1%（每级）', baseCost: 300000, maxLevel: 5 },
  { id: 'swapOpt', title: '利息精算', desc: '隔夜利息支出 -10%（每级，收益方向不减）', baseCost: 200000, maxLevel: 5 },
  { id: 'leverageMastery', title: '保证金效率', desc: '最大杠杆 +2 倍（每级）', baseCost: 600000, maxLevel: 5 },
];

/** 银行事件的三种模板，触发时随机取一种。 */
export const BANK_EVENTS: ReadonlyArray<{
  kind: BankEventKind; title: string; desc: string; value: number;
}> = [
  { kind: 'rateDown', title: '银行降息', desc: '新贷款利息 -1 个百分点', value: 0.01 },
  { kind: 'limitUp', title: '额度上调', desc: '新贷款额度 +20%', value: 0.2 },
  { kind: 'termUp', title: '期限放宽', desc: '新贷款还款期 +1 天', value: 1 },
];

/** 面板展示用的公告（去掉内部真值方向）。 */
export type NewsAnnouncementView = Omit<NewsAnnouncement, 'direction'> & { label: string };

export class Game {
  readonly opts: GameOptions;
  market: Market;
  account: Account;
  private readonly customRng: (() => number) | null;
  private rng: Rng;

  day = 0;
  phase: Phase = 'running';
  speed: Speed = 1;
  private negativeDays = 0;
  private loan: Loan | null = null;
  private nextLoanId = 1;
  private nextForecastId = 1;
  private nextNewsId = 1;
  private chance: number;
  private abilities = new Map<AbilityId, number>();
  private forecasts: Forecast[] = [];
  private bankEvents: BankEvent[] = [];
  private nextBankEventId = 1;
  private newsList: NewsAnnouncement[] = [];
  private wonKeptPlaying = false;
  /** 结束原因：破产或主动收手，面板结算卡按它显示。 */
  private overReason: OverReason = null;
  /** 权益曲线：每天收盘记一次。 */
  equityHistory: Array<{ day: number; equity: number }> = [];

  constructor(opts: GameOptions = GAME_DEFAULTS, rng?: () => number) {
    this.opts = opts;
    this.customRng = rng ?? null;
    this.rng = new Rng(opts.seed ^ 0x5f3759df);
    this.market = new Market(opts.seed);
    this.account = new Account(opts);
    this.chance = opts.eventChance;
    this.applyTechBonus();
  }

  /** 随机源：优先注入的自定义函数（测试用），否则内置可存档 rng。 */
  private rand(): number {
    return this.customRng ? this.customRng() : this.rng.next();
  }

  // ── 品种与价格 ──────────────────────────────────────────────────────────
  /** 全品种价格视图。量化建模收窄点差（最低收到原始的四成）。 */
  prices(): Prices {
    const out: Prices = {};
    const factor = Math.max(0.4, 1 - this.level('quant') * 0.08);
    for (const m of this.market.all()) {
      const half = (m.def.spreadRate / 2) * factor;
      out[m.def.id] = { mid: m.price, buy: m.price * (1 + half), sell: m.price * (1 - half) };
    }
    return out;
  }

  /** 隔夜利息比例：每个品种的 swap 定义来自行情引擎。利息精算只减免支出方向。 */
  private swapFor = (symbol: string, side: Side): number => {
    const def = symbolDef(symbol);
    const rate = side === 'long' ? def.swapLong : def.swapShort;
    return rate < 0 ? rate * (1 - this.level('swapOpt') * 0.1) : rate;
  };

  // ── 能力派生值 ──────────────────────────────────────────────────────────
  level(id: AbilityId): number {
    return this.abilities.get(id) ?? 0;
  }

  get credibility(): number {
    return Math.min(this.opts.maxCredibility, this.opts.minCredibility + this.level('credibility') * 0.05);
  }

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

  get minLoanRate(): number {
    return this.opts.minLoanRate;
  }

  /** 借得越多利率越低：按额度比例在 [minLoanRate, loanRate] 间线性插值。 */
  rateFor(amount: number): number {
    const ratio = Math.min(1, Math.max(0, amount / this.loanLimit));
    return this.loanRate - (this.loanRate - this.opts.minLoanRate) * ratio;
  }

  get bankruptLimit(): number {
    return this.opts.bankruptDays + this.level('tolerance');
  }

  // ── 生存模式（洪福齐天） ────────────────────────────────────────────────
  /** 第 week 期应缴的上贡金额：逐期指数递增。 */
  tributeFor(week: number): number {
    return Math.round(this.opts.survivalBase * Math.pow(1 + this.opts.survivalGrowth, week - 1));
  }

  /** 下一期上贡（第几期、哪一天、缴多少）；标准模式为 null。 */
  get nextTribute(): { week: number; day: number; amount: number } | null {
    if (this.opts.mode !== 'survival') return null;
    const week = Math.floor(this.day / this.opts.survivalEvery) + 1;
    return { week, day: week * this.opts.survivalEvery, amount: this.tributeFor(week) };
  }

  /** 把科技类能力的等级换算成账户加成（杠杆上限、追缴/强平线）。 */
  private applyTechBonus(): void {
    this.account.leverageBonus = this.level('leverageMastery') * 2;
    this.account.maintenanceRelief = this.level('riskCtrl') * 0.005;
    this.account.liquidationRelief = this.level('riskCtrl') * 0.002;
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
    this.applyTechBonus();
    return { ok: true, level: lv + 1, cost, message: `${def.title}升到 ${lv + 1} 级，花费 ${cost}。` };
  }

  // ── 银行 ────────────────────────────────────────────────────────────────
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

  /** 当前贷款的应还总计（本金 + 利息）。贷款条件在借出时锁定。 */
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

  repay(): { ok: boolean; message: string } {
    if (!this.loan) return { ok: false, message: '没有待还的贷款。' };
    const total = this.loan.principal * (1 + this.loan.rate);
    if (this.account.cash < total) return { ok: false, message: `现金不足，需要 ${total.toFixed(2)}（含利息）。` };
    this.account.cash -= total;
    const done = this.loan;
    this.loan = null;
    return { ok: true, message: `已还清贷款 #${done.id}，共 ${total.toFixed(2)}。` };
  }

  // ── 交易入口（多品种，含点差） ──────────────────────────────────────────
  /** 市价开仓：多头按买入价（ask），空头按卖出价（bid）。 */
  open(symbol: string, side: Side, size: number, leverage: number, tp: number | null = null, sl: number | null = null): number {
    const px = this.prices()[symbol];
    if (!px) throw new Error(`没有 ${symbol} 这个品种。`);
    const fill = side === 'long' ? px.buy : px.sell;
    const p = this.account.open(symbol, side, size, leverage, fill, String(this.day));
    this.account.setExit(p.id, tp, sl);
    return p.id;
  }

  /** 同向加仓（摊平均价）。 */
  addTo(id: number, size: number): number {
    const p = this.account.positions.find((x) => x.id === id);
    if (!p) throw new Error(`没有编号为 ${id} 的持仓。`);
    const px = this.prices()[p.symbol]!;
    const fill = p.side === 'long' ? px.buy : px.sell;
    this.account.addTo(id, size, fill);
    return p.id;
  }

  /** 平仓（支持部分平仓）：多头按卖出价，空头按买入价。返回盈亏。 */
  close(id: number, size?: number): number {
    const p = this.account.positions.find((x) => x.id === id);
    if (!p) throw new Error(`没有编号为 ${id} 的持仓。`);
    const px = this.prices()[p.symbol]!;
    const fill = p.side === 'long' ? px.sell : px.buy;
    return this.account.closePartial(id, fill, size ?? p.size).pnl;
  }

  /** 挂单。 */
  placeOrder(symbol: string, side: Side, kind: 'limit' | 'stop', size: number, leverage: number, price: number): number {
    const o = this.account.placeOrder(symbol, side, kind, size, leverage, price, String(this.day));
    return o.id;
  }

  // ── 事件 ────────────────────────────────────────────────────────────────
  /** 走向预告：未触发则概率叠加，触发后回落。随机品种，预告未来 1-3 天方向。宏观研究提高触发概率。 */
  private rollForecast(): Forecast | null {
    if (this.rand() < this.chance + this.level('macro') * 0.01) {
      this.chance = this.opts.eventChance;
    } else {
      this.chance = Math.min(1, this.chance + this.opts.eventStep);
      return null;
    }
    const def = SYMBOLS[Math.floor(this.rand() * SYMBOLS.length)]!;
    const span = 1 + Math.floor(this.rand() * 3); // 1-3 天
    const future = this.market.get(def.id).peek(span);
    const credibility = this.credibility;
    const accurate = this.rand() < credibility;
    const forecasts: Forecast[] = [];
    for (let i = 0; i < future.length; i++) {
      const c = future[i]!;
      const real: 'up' | 'down' = c.close >= c.open ? 'up' : 'down';
      const shown: 'up' | 'down' = accurate ? real : (real === 'up' ? 'down' : 'up');
      forecasts.push({
        id: this.nextForecastId++, symbol: def.id, issuedDay: this.day,
        day: this.day + i + 1, direction: shown, credibility, correct: accurate,
      });
    }
    this.forecasts.push(...forecasts);
    return forecasts[0] ?? null;
  }

  /** 银行事件：固定概率，无叠加。只影响事件期间新办的贷款。 */
  private rollBankEvent(): BankEvent | null {
    if (this.rand() >= this.opts.bankEventChance) return null;
    const template = BANK_EVENTS[Math.floor(this.rand() * BANK_EVENTS.length)]!;
    const event: BankEvent = {
      id: this.nextBankEventId++, kind: template.kind,
      title: template.title, desc: template.desc, value: template.value,
      issuedDay: this.day, untilDay: this.day + this.opts.bankEventDays - 1,
    };
    this.bankEvents.push(event);
    return event;
  }

  /** 新闻事件：今天宣布、次日跳空。方向内部保留，不给玩家。 */
  private rollNews(): NewsAnnouncement | null {
    if (this.rand() >= this.opts.newsChance) return null;
    const def = SYMBOLS[Math.floor(this.rand() * SYMBOLS.length)]!;
    const magnitude = 0.01 + this.rand() * 0.03;
    const direction: 'up' | 'down' = this.rand() < 0.5 ? 'up' : 'down';
    const title = NEWS_TITLES[Math.floor(this.rand() * NEWS_TITLES.length)]!;
    const news: NewsAnnouncement = {
      id: this.nextNewsId++, symbol: def.id, title,
      day: this.day + 1, magnitude, direction,
    };
    this.newsList.push(news);
    return news;
  }

  /** 结算到期的旧预告：只核对方向，不改变行情。 */
  private resolveForecasts(candles: Record<string, { close: number; open: number }>): DayOutcome['resolved'] {
    const out: DayOutcome['resolved'] = [];
    for (const f of this.forecasts.filter((x) => x.day === this.day)) {
      const c = candles[f.symbol]!;
      const actual: 'up' | 'down' = c.close >= c.open ? 'up' : 'down';
      out.push({ forecast: f, actual, hit: f.direction === actual });
    }
    if (out.length) this.forecasts = this.forecasts.filter((f) => f.day !== this.day);
    return out;
  }

  // ── 日推进 ──────────────────────────────────────────────────────────────
  /** 推进一天：行情 → 挂单撮合 → 隔夜利息/止盈止损/强平 → 破产/通关 → 事件。 */
  advanceDay(nowIso: string): DayOutcome {
    const candles = this.market.tickAll(nowIso);
    this.day += 1;

    // 挂单撮合（按收盘价）。
    const prices = this.prices();
    const { fills, rejected } = this.account.fillOrders(prices, String(this.day));

    // 结算：隔夜利息（当日刚成交的仓位不计）→ 止盈止损 → 追缴强平 → 通关。
    const outcome = this.account.settle(prices, this.swapFor, String(this.day));
    outcome.fills = fills;
    outcome.rejected = rejected;

    // 今天到期的新闻核对实际方向。
    let newsHit: DayOutcome['newsHit'] = null;
    const hitNews = this.newsList.find((n) => n.day === this.day);
    if (hitNews) {
      const c = candles[hitNews.symbol]!;
      newsHit = { announcement: hitNews, actual: c.close >= c.open ? 'up' : 'down' };
    }

    const equity = outcome.snapshot.equity;
    this.negativeDays = equity < 0 ? this.negativeDays + 1 : 0;
    this.equityHistory.push({ day: this.day, equity: Math.round(equity * 100) / 100 });
    if (this.equityHistory.length > 500) this.equityHistory.shift();

    let bankruptReason: DayOutcome['bankruptReason'] = null;
    let loanDue = false;
    if (this.loan && this.day >= this.loan.dueDay) {
      loanDue = true;
      bankruptReason = 'loan';
    } else if (this.negativeDays >= this.bankruptLimit) {
      bankruptReason = 'negative';
    }

    // 生存模式（洪福齐天）：每 survivalEvery 天缴一次上贡，金额逐期递增；缴不上当场出局。
    let tribute: DayOutcome['tribute'] = null;
    if (this.opts.mode === 'survival' && this.day % this.opts.survivalEvery === 0) {
      const week = this.day / this.opts.survivalEvery;
      const amount = this.tributeFor(week);
      const paid = this.account.cash >= amount;
      if (paid) this.account.cash -= amount;
      else bankruptReason = 'tribute';
      tribute = { day: this.day, week, amount, paid };
    }

    const resolved = this.resolveForecasts(candles);
    let forecast: Forecast | null = null;
    let bankEvent: BankEvent | null = null;
    let news: NewsAnnouncement | null = null;
    if (!bankruptReason) {
      forecast = this.rollForecast();
      bankEvent = this.rollBankEvent();
      news = this.rollNews();
      // 明天到期的新闻现在就注入跳空（下一轮 tick 消费）。
      for (const n of this.newsList) {
        if (n.day === this.day + 1) {
          this.market.get(n.symbol).injectGap(n.direction === 'up' ? n.magnitude : -n.magnitude);
        }
      }
    }

    // 破产优先：同一天既达标又破产时按破产处理，不弹通关选择。生存模式没有通关目标。
    const won = outcome.won && this.opts.mode === 'standard' && bankruptReason === null && !this.wonKeptPlaying && this.phase === 'running';
    if (bankruptReason) {
      this.phase = 'over';
      this.overReason = bankruptReason;
    } else if (won && !this.wonKeptPlaying && this.phase === 'running') {
      this.phase = 'won'; // 停在这里等玩家选结束还是继续
    }

    const result: DayOutcome = {
      day: this.day,
      prices: Object.fromEntries(Object.entries(candles).map(([k, c]) => [k, c.close])),
      outcome, negativeDays: this.negativeDays,
      bankrupt: bankruptReason !== null, bankruptReason,
      won, loanDue, forecast, bankEvent, news, resolved, newsHit, tribute,
    };
    return result;
  }

  finish(): void {
    this.phase = 'over';
    this.overReason = 'finished';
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

  /** 当前生效的新闻公告（去掉内部方向）。 */
  get activeNews(): NewsAnnouncementView[] {
    return this.newsList
      .filter((n) => n.day > this.day)
      .map((n) => ({ id: n.id, symbol: n.symbol, title: n.title, day: n.day, magnitude: n.magnitude, label: symbolDef(n.symbol).label }));
  }

  get snapshot(): GameState {
    const prices = this.prices();
    const snap = this.account.snapshot(prices);
    return {
      day: this.day, phase: this.phase, speed: this.speed,
      cash: snap.cash, positions: snap.positions as GameState['positions'],
      orders: snap.orders as GameState['orders'],
      negativeDays: this.negativeDays,
      loan: this.loan ? { ...this.loan } : null,
      eventChance: this.chance,
      abilities: ABILITIES.map((a) => ({ id: a.id, level: this.level(a.id) })),
      forecasts: this.forecasts.map((f) => ({ ...f })),
      bankEvents: this.activeBankEvents.map((e) => ({ ...e })),
      news: this.activeNews,
      equityHistory: this.equityHistory.map((p) => ({ ...p })),
      price: this.prices().usdjpy?.mid ?? 0,
      wonKeptPlaying: this.wonKeptPlaying,
      overReason: this.overReason,
      mode: this.opts.mode,
      tribute: this.nextTribute,
    };
  }

  // ── 存档 ────────────────────────────────────────────────────────────────
  /** 序列化全部动态状态（含行情与随机数状态），JSON 可直接落盘。 */
  serialize(): string {
    return JSON.stringify({
      version: 3,
      opts: this.opts,
      mode: this.opts.mode,
      day: this.day,
      phase: this.phase,
      speed: this.speed,
      negativeDays: this.negativeDays,
      loan: this.loan,
      nextLoanId: this.nextLoanId,
      nextForecastId: this.nextForecastId,
      nextNewsId: this.nextNewsId,
      nextBankEventId: this.nextBankEventId,
      chance: this.chance,
      abilities: [...this.abilities.entries()],
      forecasts: this.forecasts,
      bankEvents: this.bankEvents,
      newsList: this.newsList,
      wonKeptPlaying: this.wonKeptPlaying,
      overReason: this.overReason,
      equityHistory: this.equityHistory,
      market: this.market.save(),
      account: this.account.save(),
      rng: this.customRng ? null : this.rng.state,
    });
  }

  /** 从存档恢复。opts 用当前配置重建（配置变化以新配置为准）。 */
  static deserialize(json: string, opts: GameOptions = GAME_DEFAULTS, rng?: () => number): Game {
    const d = JSON.parse(json) as Record<string, unknown> & {
      version: number; day: number; phase: Phase; speed: Speed;
      negativeDays: number; loan: Loan | null; nextLoanId: number;
      nextForecastId: number; nextNewsId: number; nextBankEventId: number;
      chance: number; abilities: Array<[AbilityId, number]>;
      forecasts: Forecast[]; bankEvents: BankEvent[]; newsList: NewsAnnouncement[];
      wonKeptPlaying: boolean; overReason: OverReason; equityHistory: Array<{ day: number; equity: number }>;
      market: ReturnType<Market['save']>; account: ReturnType<Account['save']>;
      rng: number | null; mode?: GameMode;
    };
    if (d.version !== 3) throw new Error(`存档版本不支持（${d.version}）。`);
    // 模式跟存档走（旧档无 mode 字段视为标准）；生存参数取当前配置。
    const g = new Game({ ...opts, mode: d.mode ?? 'standard' }, rng);
    const w = g as unknown as {
      negativeDays: number; loan: Loan | null; nextLoanId: number;
      nextForecastId: number; nextNewsId: number; nextBankEventId: number;
      chance: number; abilities: Map<AbilityId, number>;
      forecasts: Forecast[]; bankEvents: BankEvent[]; newsList: NewsAnnouncement[];
      wonKeptPlaying: boolean; overReason: OverReason; rng: Rng;
    };
    g.day = d.day;
    g.phase = d.phase;
    g.speed = d.speed;
    w.negativeDays = d.negativeDays;
    w.loan = d.loan;
    w.nextLoanId = d.nextLoanId;
    w.nextForecastId = d.nextForecastId;
    w.nextNewsId = d.nextNewsId;
    w.nextBankEventId = d.nextBankEventId;
    w.chance = d.chance;
    w.abilities = new Map(d.abilities);
    g.applyTechBonus(); // 科技加成是派生值，读档后按等级重算
    w.forecasts = d.forecasts;
    w.bankEvents = d.bankEvents;
    w.newsList = d.newsList;
    w.wonKeptPlaying = d.wonKeptPlaying;
    w.overReason = d.overReason ?? null; // 旧存档兼容
    g.equityHistory = d.equityHistory;
    g.market = Market.restore(d.market);
    g.account.restore(d.account);
    if (d.rng !== null && !rng) w.rng.state = d.rng >>> 0;
    return g;
  }
}

/** 一份可存档的快照（面板展示用）。 */
export interface GameState {
  day: number;
  phase: Phase;
  speed: Speed;
  cash: number;
  positions: ReturnType<Account['snapshot']>['positions'];
  orders: ReturnType<Account['snapshot']>['orders'];
  negativeDays: number;
  loan: Loan | null;
  eventChance: number;
  abilities: Ability[];
  forecasts: Forecast[];
  bankEvents: BankEvent[];
  news: NewsAnnouncementView[];
  equityHistory: Array<{ day: number; equity: number }>;
  price: number;
  wonKeptPlaying: boolean;
  overReason: OverReason;
  /** 游戏模式与下一期上贡（生存模式专用）。 */
  mode: GameMode;
  tribute: { week: number; day: number; amount: number } | null;
}
