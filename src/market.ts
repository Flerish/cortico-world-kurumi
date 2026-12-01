/**
 * 本地行情引擎：多货币对、regime 状态机（趋势/震荡/剧烈）、点差、隔夜利息参数、
 * 可注入跳空（新闻用）。确定性伪随机，同种子复现同一段行情；不接任何真实市场数据。
 */

export interface Candle {
  index: number;
  ts: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

/** 行情状态：趋势（有方向漂移）、震荡（窄幅）、剧烈（高波动+偶发跳空）。 */
export type Regime = 'trend' | 'range' | 'shock';

export interface SymbolDef {
  id: string;
  label: string;
  startPrice: number;
  /** 基础波动：每根 K 线的最大波动比例。 */
  volatility: number;
  /** 半点差（占价比例）：买单按 mid*(1+s/2)，卖单按 mid*(1-s/2)。 */
  spreadRate: number;
  /** 隔夜利息：持仓每过一天按名义仓位比例收付（正=收，负=付）。 */
  swapLong: number;
  swapShort: number;
}

/** 内置三个货币对：波动特征、点差与隔夜利息各不相同。 */
export const SYMBOLS: readonly SymbolDef[] = [
  { id: 'usdjpy', label: 'USD/JPY', startPrice: 150, volatility: 0.012, spreadRate: 0.0008, swapLong: -0.0002, swapShort: 0.00008 },
  { id: 'eurusd', label: 'EUR/USD', startPrice: 1.08, volatility: 0.010, spreadRate: 0.0006, swapLong: -0.00012, swapShort: 0.00005 },
  { id: 'gbpusd', label: 'GBP/USD', startPrice: 1.26, volatility: 0.015, spreadRate: 0.0010, swapLong: -0.00025, swapShort: 0.00010 },
];

export function symbolDef(id: string): SymbolDef {
  const s = SYMBOLS.find((x) => x.id === id);
  if (!s) throw new Error(`没有 ${id} 这个品种。`);
  return s;
}

/** xorshift32：小、快、可复现，够游戏用。 */
export class Rng {
  state: number;
  constructor(seed: number) {
    this.state = (seed >>> 0) || 1;
  }
  next(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x >>> 0;
    return this.state / 0x100000000;
  }
}

interface SymbolSave {
  id: string;
  rng: number;
  regime: Regime;
  trendDir: 1 | -1;
  regimeDays: number;
  /** 待消费的跳空（新闻注入后、tick 前存档时不能丢）。 */
  gap: number;
  candles: Candle[];
}

/** 单品种行情：随机游走 + regime 状态机 + 点差报价。 */
export class SymbolMarket {
  readonly def: SymbolDef;
  private rng: Rng;
  private candles: Candle[] = [];
  regime: Regime = 'range';
  private trendDir: 1 | -1 = 1;
  private regimeDays = 0;
  /** 外部注入的下一根跳空比例（新闻），tick 时消费并清零。 */
  private gap = 0;

  constructor(def: SymbolDef, seed: number) {
    this.def = def;
    this.rng = new Rng(seed);
  }

  get price(): number {
    const last = this.candles[this.candles.length - 1];
    return last ? last.close : this.def.startPrice;
  }

  /** 买入价（ask）：做多开仓、做空平仓按这个价。 */
  get buyPrice(): number {
    return this.price * (1 + this.def.spreadRate / 2);
  }

  /** 卖出价（bid）：做空开仓、做多平仓按这个价。 */
  get sellPrice(): number {
    return this.price * (1 - this.def.spreadRate / 2);
  }

  get history(): readonly Candle[] {
    return this.candles;
  }

  get regimeLabel(): string {
    return this.regime === 'trend' ? '趋势' : this.regime === 'range' ? '震荡' : '剧烈';
  }

  /** 新闻注入下一根的跳空（正涨负跌）。 */
  injectGap(pct: number): void {
    this.gap += pct;
  }

  /** 当前 regime 下的波动与漂移参数。 */
  private tickParams(): { vol: number; drift: number } {
    const v = this.def.volatility;
    if (this.regime === 'trend') return { vol: v * 0.9, drift: this.trendDir * v * 0.35 };
    if (this.regime === 'range') return { vol: v * 0.55, drift: 0 };
    return { vol: v * 1.8, drift: (this.rng.next() * 2 - 1) * v * 0.5 };
  }

  /** 每根 K 线有概率切换 regime；同一段 regime 超过 12 根强制切换。 */
  private maybeSwitchRegime(): void {
    this.regimeDays += 1;
    if (this.rng.next() < 0.12 || this.regimeDays > 12) {
      const pool: Regime[] = (['trend', 'range', 'shock'] as Regime[]).filter((r) => r !== this.regime);
      this.regime = pool[Math.floor(this.rng.next() * pool.length)]!;
      this.trendDir = this.rng.next() < 0.5 ? 1 : -1;
      this.regimeDays = 0;
    }
  }

  /** 推进一根 K 线。 */
  tick(ts: string): Candle {
    const open = this.price;
    this.maybeSwitchRegime();
    const { vol, drift } = this.tickParams();
    let shock = (this.rng.next() * 2 - 1) * vol + drift;
    // 剧烈 regime 里小概率日内跳空。
    if (this.regime === 'shock' && this.rng.next() < 0.08) {
      shock += (this.rng.next() < 0.5 ? -1 : 1) * (0.02 + this.rng.next() * 0.02);
    }
    shock += this.gap;
    this.gap = 0;
    const close = Math.max(0.0001, open * (1 + shock));
    // 影线只是实体上下的小须（各占日内波动的一半以内），实体主导 K 线形态，
    // 对齐真实 FX 蜡烛图观感——此前上下各加一整段等长影线，图会变成"长轴挂小块"。
    const upWick = open * vol * this.rng.next() * 0.45;
    const dnWick = open * vol * this.rng.next() * 0.45;
    const candle: Candle = {
      index: this.candles.length + 1, ts, open,
      high: Math.max(open, close) + upWick,
      low: Math.max(0.0001, Math.min(open, close) - dnWick),
      close,
    };
    this.candles.push(candle);
    if (this.candles.length > 500) this.candles.splice(0, this.candles.length - 500);
    return candle;
  }

  /** 克隆当前状态推演，不影响真实行情（事件预告用）。 */
  peek(n: number): Candle[] {
    const c = this.fork();
    const out: Candle[] = [];
    for (let i = 0; i < n; i++) out.push(c.tick(''));
    return out;
  }

  private fork(): SymbolMarket {
    const c = new SymbolMarket(this.def, 1);
    c.rng = new Rng(this.rng.state);
    c.regime = this.regime;
    c.trendDir = this.trendDir;
    c.regimeDays = this.regimeDays;
    c.candles = this.candles.map((x) => ({ ...x }));
    (c as unknown as { gap: number }).gap = this.gap; // 待生效跳空也要进推演，否则预告漏掉新闻冲击
    return c;
  }

  save(): SymbolSave {
    return {
      id: this.def.id, rng: this.rng.state, regime: this.regime,
      trendDir: this.trendDir, regimeDays: this.regimeDays, gap: this.gap,
      candles: this.candles.map((c) => ({ ...c })),
    };
  }

  static restore(s: SymbolSave): SymbolMarket {
    const def = symbolDef(s.id);
    const m = new SymbolMarket(def, 1);
    m.rng = new Rng(1);
    m.rng.state = s.rng >>> 0;
    m.regime = s.regime;
    m.trendDir = s.trendDir;
    m.regimeDays = s.regimeDays;
    m.gap = s.gap ?? 0;
    m.candles = s.candles.map((c) => ({ ...c }));
    return m;
  }
}

/** 多品种行情容器。 */
export class Market {
  private readonly map = new Map<string, SymbolMarket>();

  constructor(seed: number) {
    SYMBOLS.forEach((def, i) => this.map.set(def.id, new SymbolMarket(def, seed + i * 7919)));
  }

  get(id: string): SymbolMarket {
    const m = this.map.get(id);
    if (!m) throw new Error(`没有 ${id} 这个品种。`);
    return m;
  }

  all(): SymbolMarket[] {
    return [...this.map.values()];
  }

  /** 所有品种推进一天。 */
  tickAll(ts: string): Record<string, Candle> {
    const out: Record<string, Candle> = {};
    for (const m of this.map.values()) out[m.def.id] = m.tick(ts);
    return out;
  }

  save(): SymbolSave[] {
    return this.all().map((m) => m.save());
  }

  static restore(saves: SymbolSave[]): Market {
    const m = Object.create(Market.prototype) as Market;
    const map = new Map<string, SymbolMarket>();
    for (const s of saves) map.set(s.id, SymbolMarket.restore(s));
    (m as unknown as { map: Map<string, SymbolMarket> }).map = map;
    return m;
  }
}
