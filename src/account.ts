/** FX 模拟账户：保证金交易、逐 tick 结算、追缴与强平。全部是游戏内数字，不接真实市场。 */

export type Side = 'long' | 'short';

export interface Position {
  id: number;
  side: Side;
  /** 名义仓位（游戏内单位）。 */
  size: number;
  leverage: number;
  openPrice: number;
  openedAt: string;
}

export interface AccountSnapshot {
  cash: number;
  positions: readonly Position[];
  unrealized: number;
  equity: number;
  usedMargin: number;
  marginLevel: number;
}

export interface AccountOptions {
  startCash: number;
  targetEquity: number;
  maxLeverage: number;
  maintenanceRate: number;
  liquidationRate: number;
  reliefCash: number;
}

/** 一次 tick 后的结算结果，World 据此决定是否推事件。 */
export interface TickOutcome {
  snapshot: AccountSnapshot;
  marginCall: boolean;
  liquidated: Position[];
  won: boolean;
  price: number;
}

/** 纯逻辑账户：行情价格由外部传入，账户本身不生成 K 线。 */
export class Account {
  cash: number;
  positions: Position[] = [];
  private nextId = 1;
  private won = false;
  readonly opts: AccountOptions;

  constructor(opts: AccountOptions) {
    this.opts = opts;
    this.cash = opts.startCash;
  }

  /** 名义仓位占用的保证金。 */
  private marginOf(p: Position): number {
    return (p.size * p.openPrice) / p.leverage;
  }

  /** 未实现盈亏：按当前价与开仓价之差计。 */
  unrealizedAt(price: number): number {
    let sum = 0;
    for (const p of this.positions) {
      const diff = price - p.openPrice;
      sum += p.side === 'long' ? diff * p.size : -diff * p.size;
    }
    return sum;
  }

  snapshot(price: number): AccountSnapshot {
    const unrealized = this.unrealizedAt(price);
    const usedMargin = this.positions.reduce((sum, p) => sum + this.marginOf(p), 0);
    const equity = this.cash + unrealized;
    const marginLevel = usedMargin > 0 ? equity / usedMargin : Number.POSITIVE_INFINITY;
    return {
      cash: this.cash,
      positions: [...this.positions],
      unrealized,
      equity,
      usedMargin,
      marginLevel,
    };
  }

  /** 开仓。size 为名义单位数，leverage 为倍数；保证金从现金里占用。 */
  open(side: Side, size: number, leverage: number, price: number, at: string): Position {
    if (side !== 'long' && side !== 'short') throw new Error('方向只能是 long 或 short。');
    if (!Number.isFinite(size) || size <= 0) throw new Error('仓位必须是正数。');
    if (!Number.isFinite(leverage) || leverage < 1 || leverage > this.opts.maxLeverage) {
      throw new Error(`杠杆必须在 1 到 ${this.opts.maxLeverage} 之间。`);
    }
    const margin = (size * price) / leverage;
    if (margin > this.cash) throw new Error(`保证金不足：需要 ${margin.toFixed(2)}，可用 ${this.cash.toFixed(2)}。`);
    const position: Position = { id: this.nextId++, side, size, leverage, openPrice: price, openedAt: at };
    this.positions.push(position);
    this.cash -= margin;
    return position;
  }

  /** 平仓：归还保证金，把盈亏结算进现金。 */
  close(id: number, price: number): number {
    const index = this.positions.findIndex((p) => p.id === id);
    if (index < 0) throw new Error(`没有编号为 ${id} 的持仓。`);
    const p = this.positions[index]!;
    const diff = price - p.openPrice;
    const pnl = p.side === 'long' ? diff * p.size : -diff * p.size;
    this.cash += this.marginOf(p) + pnl;
    this.positions.splice(index, 1);
    return pnl;
  }

  /** 全部强平，返回每笔的盈亏。 */
  private liquidateAll(price: number): Position[] {
    const closed = [...this.positions];
    for (const p of closed) this.close(p.id, price);
    return closed;
  }

  /** 破产救济：现金低于起始资金的 10% 且无持仓时可领。 */
  relief(): number {
    if (this.positions.length > 0) throw new Error('还有持仓，不能领救济金。');
    if (this.cash > this.opts.startCash * 0.1) throw new Error('还没到破产线，不能领救济金。');
    this.cash += this.opts.reliefCash;
    return this.cash;
  }

  /** 每根 K 线推进后结算：追缴、强平、通关判定。 */
  settle(price: number): TickOutcome {
    const snap = this.snapshot(price);
    let liquidated: Position[] = [];
    let marginCall = false;

    if (this.positions.length > 0) {
      if (snap.marginLevel < this.opts.liquidationRate) {
        liquidated = this.liquidateAll(price);
      } else if (snap.marginLevel < this.opts.maintenanceRate) {
        marginCall = true;
      }
    }

    const final = this.snapshot(price);
    if (final.equity >= this.opts.targetEquity) this.won = true;
    return { snapshot: final, marginCall, liquidated, won: this.won, price };
  }

  get isWon(): boolean {
    return this.won;
  }
}
