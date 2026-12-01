/** 本地行情引擎：确定性伪随机游走生成 K 线。不接任何真实市场数据，纯游戏内数字。 */

export interface Candle {
  index: number;
  ts: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface MarketOptions {
  /** 随机种子，同一种子可复现同一段行情。 */
  seed: number;
  /** 起始价格。 */
  startPrice: number;
  /** 每根 K 线的最大波动比例，例如 0.02 = ±2%。 */
  volatility: number;
  /** 每根 K 线的漂移比例，正数偏涨、负数偏跌。 */
  drift: number;
}

/** xorshift32：小、快、可复现，够游戏用。 */
export class Market {
  private state: number;
  private candles: Candle[] = [];
  readonly opts: MarketOptions;

  constructor(opts: MarketOptions) {
    this.opts = opts;
    this.state = (opts.seed >>> 0) || 1;
  }

  private rand(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x >>> 0;
    return this.state / 0x100000000;
  }

  /** 当前价：最后一根 K 线的收盘价，未出 K 线时为起始价。 */
  get price(): number {
    const last = this.candles[this.candles.length - 1];
    return last ? last.close : this.opts.startPrice;
  }

  get history(): readonly Candle[] {
    return this.candles;
  }

  /** 推进一根 K 线，ts 由调用方按部署时区生成。 */
  tick(ts: string): Candle {
    const open = this.price;
    const shock = (this.rand() * 2 - 1) * this.opts.volatility + this.opts.drift;
    const close = Math.max(0.01, open * (1 + shock));
    const wick = open * this.opts.volatility * this.rand();
    const high = Math.max(open, close) + wick;
    const low = Math.max(0.01, Math.min(open, close) - wick);
    const candle: Candle = { index: this.candles.length + 1, ts, open, high, low, close };
    this.candles.push(candle);
    return candle;
  }

  /** 最近 n 根 K 线，用于回执展示。 */
  recent(n: number): Candle[] {
    return this.candles.slice(-Math.max(1, n));
  }

  /**
   * 预看未来 n 根 K 线：复制当前随机状态推演，不改真实行情。
   * 事件预告用它在发出时就知道未来方向，才能按可信度决定如实或反说。
   */
  peek(n: number): Candle[] {
    const saved = this.state;
    const out: Candle[] = [];
    let prev = this.price;
    for (let i = 0; i < n; i++) {
      const shock = (this.rand() * 2 - 1) * this.opts.volatility + this.opts.drift;
      const close = Math.max(0.01, prev * (1 + shock));
      out.push({ index: this.candles.length + i + 1, ts: '', open: prev, high: close, low: close, close });
      prev = close;
    }
    this.state = saved;
    return out;
  }
}
