/**
 * FX 模拟账户：保证金交易、多品种持仓、部分平仓、加仓摊平、
 * 挂单（限价/止损）、止盈止损、隔夜利息。全部是游戏内数字，不接真实市场。
 */
import { symbolDef } from './market.ts';

export type Side = 'long' | 'short';
export type OrderKind = 'limit' | 'stop';

export interface Position {
  id: number;
  symbol: string;
  side: Side;
  /** 名义仓位（游戏内单位）。 */
  size: number;
  leverage: number;
  /** 开仓均价（加仓后按仓位加权）。 */
  openPrice: number;
  openedAt: string;
  /** 止盈价：到价自动平仓，null = 未设置。 */
  tp: number | null;
  /** 止损价：到价自动平仓，null = 未设置。 */
  sl: number | null;
}

export interface PendingOrder {
  id: number;
  symbol: string;
  side: Side;
  size: number;
  leverage: number;
  kind: OrderKind;
  /** 触发价（按中间价比较）。 */
  price: number;
  createdAt: string;
}

/** 一个品种在某一时刻的三个价：中间价、买入价（ask）、卖出价（bid）。 */
export interface PriceView { mid: number; buy: number; sell: number }
export type Prices = Record<string, PriceView>;

export interface AccountSnapshot {
  cash: number;
  positions: readonly Position[];
  orders: readonly PendingOrder[];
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

/** 一次结算后的结果，World 据此决定是否推事件。 */
export interface TickOutcome {
  snapshot: AccountSnapshot;
  marginCall: boolean;
  liquidated: Position[];
  /** 隔夜利息收付明细。 */
  swaps: Array<{ symbol: string; side: Side; amount: number }>;
  /** 止盈/止损自动平掉的仓位。 */
  exits: Array<{ position: Position; reason: 'tp' | 'sl'; price: number; pnl: number }>;
  /** 今天成交的挂单。 */
  fills: Array<{ order: PendingOrder; position: Position; fillPrice: number }>;
  /** 因保证金不足被撤销的挂单。 */
  rejected: Array<{ order: PendingOrder; reason: string }>;
  won: boolean;
}

/** 行情价格由外部传入，账户本身不生成 K 线。 */
export class Account {
  cash: number;
  positions: Position[] = [];
  orders: PendingOrder[] = [];
  private nextId = 1;
  private nextOrderId = 1;
  private won = false;
  readonly opts: AccountOptions;
  /** 科技加成（由 Game 依「保证金效率」等级设置）：杠杆上限增量。 */
  leverageBonus = 0;
  /** 科技加成（由 Game 依「风控算法」等级设置）：追缴/强平线每日下移量。 */
  maintenanceRelief = 0;
  liquidationRelief = 0;

  constructor(opts: AccountOptions) {
    this.opts = opts;
    this.cash = opts.startCash;
  }

  /** 生效中的杠杆上限（含科技加成）。 */
  get maxLeverage(): number {
    return this.opts.maxLeverage + this.leverageBonus;
  }

  private marginOf(p: Position): number {
    return (p.size * p.openPrice) / p.leverage;
  }

  /** 未实现盈亏：多头按卖出价（bid）估、空头按买入价（ask）估，取保守值。 */
  unrealizedAt(prices: Prices): number {
    let sum = 0;
    for (const p of this.positions) {
      const px = prices[p.symbol];
      if (!px) continue;
      const exit = p.side === 'long' ? px.sell : px.buy;
      const diff = exit - p.openPrice;
      sum += p.side === 'long' ? diff * p.size : -diff * p.size;
    }
    return sum;
  }

  snapshot(prices: Prices): AccountSnapshot {
    const unrealized = this.unrealizedAt(prices);
    const usedMargin = this.positions.reduce((sum, p) => sum + this.marginOf(p), 0);
    const equity = this.cash + unrealized;
    const marginLevel = usedMargin > 0 ? equity / usedMargin : Number.POSITIVE_INFINITY;
    return {
      cash: this.cash,
      positions: this.positions.map((p) => ({ ...p })),
      orders: this.orders.map((o) => ({ ...o })),
      unrealized,
      equity,
      usedMargin,
      marginLevel,
    };
  }

  /** 开仓。price 为成交价（含点差，由调用方决定 ask/bid）。 */
  open(symbol: string, side: Side, size: number, leverage: number, price: number, at: string): Position {
    symbolDef(symbol); // 校验品种存在
    if (side !== 'long' && side !== 'short') throw new Error('方向只能是 long 或 short。');
    if (!Number.isFinite(size) || size <= 0) throw new Error('仓位必须是正数。');
    if (!Number.isFinite(leverage) || leverage < 1 || leverage > this.maxLeverage) {
      throw new Error(`杠杆必须在 1 到 ${this.maxLeverage} 之间。`);
    }
    const margin = (size * price) / leverage;
    if (margin > this.cash) throw new Error(`保证金不足：需要 ${margin.toFixed(2)}，可用 ${this.cash.toFixed(2)}。`);
    const position: Position = {
      id: this.nextId++, symbol, side, size, leverage, openPrice: price, openedAt: at,
      tp: null, sl: null,
    };
    this.positions.push(position);
    this.cash -= margin;
    return position;
  }

  /** 同向加仓：杠杆沿用原仓位，开仓价按仓位加权摊平。 */
  addTo(id: number, size: number, price: number): Position {
    const p = this.positions.find((x) => x.id === id);
    if (!p) throw new Error(`没有编号为 ${id} 的持仓。`);
    if (!Number.isFinite(size) || size <= 0) throw new Error('加仓数量必须是正数。');
    const margin = (size * price) / p.leverage;
    if (margin > this.cash) throw new Error(`保证金不足：需要 ${margin.toFixed(2)}，可用 ${this.cash.toFixed(2)}。`);
    const totalSize = p.size + size;
    p.openPrice = (p.openPrice * p.size + price * size) / totalSize;
    p.size = totalSize;
    this.cash -= margin;
    return p;
  }

  /** 部分平仓：结算指定数量的盈亏，归还对应比例的保证金。 */
  closePartial(id: number, price: number, size: number): { pnl: number; closed: boolean } {
    const index = this.positions.findIndex((p) => p.id === id);
    if (index < 0) throw new Error(`没有编号为 ${id} 的持仓。`);
    const p = this.positions[index]!;
    if (!Number.isFinite(size) || size <= 0) throw new Error('平仓数量必须是正数。');
    if (size > p.size) throw new Error(`平仓数量超出持仓（${p.size}）。`);
    const diff = price - p.openPrice;
    const pnl = p.side === 'long' ? diff * size : -diff * size;
    this.cash += (size * p.openPrice) / p.leverage + pnl;
    p.size -= size;
    if (p.size <= 0) this.positions.splice(index, 1);
    return { pnl, closed: p.size <= 0 };
  }

  /** 整仓平仓。 */
  close(id: number, price: number): number {
    const p = this.positions.find((x) => x.id === id);
    if (!p) throw new Error(`没有编号为 ${id} 的持仓。`);
    return this.closePartial(id, price, p.size).pnl;
  }

  /** 设置止盈/止损价（按中间价触发）。传 null 取消。 */
  setExit(id: number, tp: number | null, sl: number | null): Position {
    const p = this.positions.find((x) => x.id === id);
    if (!p) throw new Error(`没有编号为 ${id} 的持仓。`);
    p.tp = tp;
    p.sl = sl;
    return p;
  }

  // ── 挂单 ────────────────────────────────────────────────────────────────
  /** 挂单：限价（优于现价成交）或止损（突破现价成交）。 */
  placeOrder(symbol: string, side: Side, kind: OrderKind, size: number, leverage: number, price: number, at: string): PendingOrder {
    symbolDef(symbol); // 校验品种存在
    if (kind !== 'limit' && kind !== 'stop') throw new Error('挂单类型只能是 limit 或 stop。');
    if (side !== 'long' && side !== 'short') throw new Error('方向只能是 long 或 short。');
    if (!Number.isFinite(size) || size <= 0) throw new Error('仓位必须是正数。');
    if (!Number.isFinite(leverage) || leverage < 1 || leverage > this.maxLeverage) {
      throw new Error(`杠杆必须在 1 到 ${this.maxLeverage} 之间。`);
    }
    if (!Number.isFinite(price) || price <= 0) throw new Error('挂单价格必须是正数。');
    const order: PendingOrder = { id: this.nextOrderId++, symbol, side, size, leverage, kind, price, createdAt: at };
    this.orders.push(order);
    return order;
  }

  cancelOrder(id: number): PendingOrder {
    const index = this.orders.findIndex((o) => o.id === id);
    if (index < 0) throw new Error(`没有编号为 ${id} 的挂单。`);
    const [o] = this.orders.splice(index, 1);
    return o!;
  }

  /** 按中间价与挂单价比较，判断是否触发。 */
  private static triggered(o: PendingOrder, mid: number): boolean {
    if (o.kind === 'limit') return o.side === 'long' ? mid <= o.price : mid >= o.price;
    return o.side === 'long' ? mid >= o.price : mid <= o.price;
  }

  /** 每天收盘后撮合挂单：触发即按挂单价加点差成交，保证金不足则撤销。 */
  fillOrders(prices: Prices, at: string): { fills: TickOutcome['fills']; rejected: TickOutcome['rejected'] } {
    const fills: TickOutcome['fills'] = [];
    const rejected: TickOutcome['rejected'] = [];
    for (const o of [...this.orders]) {
      const px = prices[o.symbol];
      if (!px || !Account.triggered(o, px.mid)) continue;
      const s = symbolDef(o.symbol).spreadRate;
      const fillPrice = o.side === 'long' ? o.price * (1 + s / 2) : o.price * (1 - s / 2);
      this.orders = this.orders.filter((x) => x.id !== o.id);
      try {
        const p = this.open(o.symbol, o.side, o.size, o.leverage, fillPrice, at);
        fills.push({ order: { ...o }, position: p, fillPrice });
      } catch (e) {
        rejected.push({ order: { ...o }, reason: (e as Error).message });
      }
    }
    return { fills, rejected };
  }

  /** 全部强平，返回每笔的盈亏。 */
  private liquidateAll(prices: Prices): Position[] {
    const closed = [...this.positions];
    for (const p of closed) {
      const px = prices[p.symbol]!;
      this.close(p.id, p.side === 'long' ? px.sell : px.buy);
    }
    return closed;
  }

  /**
   * 每根 K 线推进后结算：隔夜利息 → 止盈止损 → 追缴强平 → 通关判定。
   * swapFor(symbol, side) 返回该品种该方向的每日隔夜利息比例。
   * todayKey：今天的日键（与 Position.openedAt 同源）。当天刚成交的仓位不计当日 swap。
   */
  settle(prices: Prices, swapFor: (symbol: string, side: Side) => number, todayKey?: string): TickOutcome {
    // 隔夜利息：按名义仓位（开仓价 × 数量）计。
    const swaps: TickOutcome['swaps'] = [];
    for (const p of this.positions) {
      if (todayKey !== undefined && p.openedAt === todayKey) continue; // 今天刚开的仓，还没隔夜
      const amount = p.size * p.openPrice * swapFor(p.symbol, p.side);
      if (amount !== 0) {
        this.cash += amount;
        swaps.push({ symbol: p.symbol, side: p.side, amount });
      }
    }

    // 止盈止损：多头触发后按触发价的卖出价平，空头按买入价平。
    const exits: TickOutcome['exits'] = [];
    for (const p of [...this.positions]) {
      const px = prices[p.symbol];
      if (!px) continue;
      const s = symbolDef(p.symbol).spreadRate;
      const hitSl = p.sl !== null && (p.side === 'long' ? px.mid <= p.sl : px.mid >= p.sl);
      const hitTp = p.tp !== null && (p.side === 'long' ? px.mid >= p.tp : px.mid <= p.tp);
      if (!hitSl && !hitTp) continue;
      const level = hitSl ? p.sl! : p.tp!;
      const exitPrice = p.side === 'long' ? level * (1 - s / 2) : level * (1 + s / 2);
      const size = p.size;
      const pnl = this.close(p.id, exitPrice);
      exits.push({ position: { ...p, size }, reason: hitSl ? 'sl' : 'tp', price: exitPrice, pnl });
    }

    // 追缴与强平（风控算法科技可下移两条线，设下限防归零）。
    let liquidated: Position[] = [];
    let marginCall = false;
    const snap = this.snapshot(prices);
    if (this.positions.length > 0) {
      const liq = Math.max(0.005, this.opts.liquidationRate - this.liquidationRelief);
      const maint = Math.max(0.02, this.opts.maintenanceRate - this.maintenanceRelief);
      if (snap.marginLevel < liq) liquidated = this.liquidateAll(prices);
      else if (snap.marginLevel < maint) marginCall = true;
    }

    const final = this.snapshot(prices);
    if (final.equity >= this.opts.targetEquity) this.won = true;
    return {
      snapshot: final, marginCall, liquidated, swaps, exits,
      fills: [], rejected: [], won: this.won,
    };
  }

  /** 破产救济：现金低于起始资金的 10% 且无持仓时可领。 */
  relief(): number {
    if (this.positions.length > 0) throw new Error('还有持仓，不能领救济金。');
    if (this.cash > this.opts.startCash * 0.1) throw new Error('还没到破产线，不能领救济金。');
    this.cash += this.opts.reliefCash;
    return this.cash;
  }

  get isWon(): boolean {
    return this.won;
  }

  /** 存档：全部动态状态。 */
  save(): AccountSave {
    return {
      cash: this.cash,
      positions: this.positions.map((p) => ({ ...p })),
      orders: this.orders.map((o) => ({ ...o })),
      nextId: this.nextId, nextOrderId: this.nextOrderId, won: this.won,
    };
  }

  restore(s: AccountSave): void {
    this.cash = s.cash;
    this.positions = s.positions.map((p) => ({ ...p }));
    this.orders = s.orders.map((o) => ({ ...o }));
    this.nextId = s.nextId;
    this.nextOrderId = s.nextOrderId;
    this.won = s.won;
  }
}

/** 账户存档形状。 */
export interface AccountSave {
  cash: number;
  positions: Position[];
  orders: PendingOrder[];
  nextId: number;
  nextOrderId: number;
  won: boolean;
}
