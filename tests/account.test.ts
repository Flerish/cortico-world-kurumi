import { describe, expect, it } from 'vitest';
import { Account, type Prices } from '../src/account.ts';

const opts = {
  startCash: 1000, targetEquity: 2000, maxLeverage: 25,
  maintenanceRate: 0.05, liquidationRate: 0.02, reliefCash: 100,
};

function prices(mid: number): Prices {
  return { usdjpy: { mid, buy: mid * 1.0004, sell: mid * 0.9996 } };
}

describe('Account 账户引擎', () => {
  it('开多占保证金，浮盈按卖出价估', () => {
    const a = new Account(opts);
    const p = a.open('usdjpy', 'long', 10, 5, prices(100).usdjpy!.buy, 'd0');
    expect(p.id).toBe(1);
    expect(a.cash).toBeCloseTo(1000 - (10 * 100.04) / 5, 6);
    const snap = a.snapshot(prices(110));
    expect(snap.unrealized).toBeCloseTo((110 * 0.9996 - 100.04) * 10, 6);
  });

  it('保证金不足拒绝开仓', () => {
    const a = new Account(opts);
    expect(() => a.open('usdjpy', 'long', 100, 1, prices(100).usdjpy!.buy, 'd0')).toThrow(/保证金不足/);
  });

  it('未知品种拒绝开仓', () => {
    const a = new Account(opts);
    expect(() => a.open('nope', 'long', 1, 1, 100, 'd0')).toThrow(/品种/);
  });

  it('部分平仓结算部分盈亏，剩余仓位均价不变', () => {
    const a = new Account(opts);
    const p = a.open('usdjpy', 'long', 10, 5, prices(100).usdjpy!.buy, 'd0');
    const r = a.closePartial(p.id, prices(110).usdjpy!.sell, 4);
    expect(r.pnl).toBeCloseTo((110 * 0.9996 - 100.04) * 4, 6);
    expect(r.closed).toBe(false);
    expect(a.positions[0]!.size).toBe(6);
    expect(a.positions[0]!.openPrice).toBeCloseTo(100.04, 6);
  });

  it('平仓数量超出持仓时报错', () => {
    const a = new Account(opts);
    const p = a.open('usdjpy', 'long', 10, 5, prices(100).usdjpy!.buy, 'd0');
    expect(() => a.closePartial(p.id, 100, 11)).toThrow(/超出持仓/);
  });

  it('同向加仓摊平开仓均价', () => {
    const a = new Account(opts);
    const p = a.open('usdjpy', 'long', 10, 5, 100, 'd0');
    a.addTo(p.id, 10, 110);
    expect(a.positions[0]!.size).toBe(20);
    expect(a.positions[0]!.openPrice).toBeCloseTo(105, 6);
    expect(a.cash).toBeCloseTo(1000 - (10 * 100) / 5 - (10 * 110) / 5, 6);
  });

  it('限价买单：中间价跌到触发价成交，成交价加点差', () => {
    const a = new Account(opts);
    const o = a.placeOrder('usdjpy', 'long', 'limit', 10, 5, 95, 'd0');
    const { fills } = a.fillOrders(prices(94), 'd1');
    expect(fills.length).toBe(1);
    expect(fills[0]!.order.id).toBe(o.id);
    expect(fills[0]!.fillPrice).toBeCloseTo(95 * 1.0004, 10);
    expect(a.orders.length).toBe(0);
  });

  it('止损卖单：中间价跌破触发价成交', () => {
    const a = new Account(opts);
    a.placeOrder('usdjpy', 'short', 'stop', 10, 5, 105, 'd0');
    const { fills } = a.fillOrders(prices(104), 'd1');
    expect(fills.length).toBe(1);
    expect(fills[0]!.fillPrice).toBeCloseTo(105 * 0.9996, 10);
  });

  it('未到价不成交，挂单保留', () => {
    const a = new Account(opts);
    a.placeOrder('usdjpy', 'long', 'limit', 10, 5, 95, 'd0');
    a.fillOrders(prices(96), 'd1');
    expect(a.orders.length).toBe(1);
    expect(a.positions.length).toBe(0);
  });

  it('到价但保证金不足：撤销挂单', () => {
    const a = new Account(opts);
    a.placeOrder('usdjpy', 'long', 'limit', 500, 1, 95, 'd0');
    const { fills, rejected } = a.fillOrders(prices(94), 'd1');
    expect(fills.length).toBe(0);
    expect(rejected.length).toBe(1);
    expect(a.orders.length).toBe(0);
  });

  it('止盈到价自动平仓，成交价按卖出价', () => {
    const a = new Account(opts);
    const p = a.open('usdjpy', 'long', 10, 5, prices(100).usdjpy!.buy, 'd0');
    a.setExit(p.id, 110, null);
    const out = a.settle(prices(111), () => 0);
    expect(out.exits.length).toBe(1);
    expect(out.exits[0]!.reason).toBe('tp');
    expect(out.exits[0]!.price).toBeCloseTo(110 * 0.9996, 10);
    expect(a.positions.length).toBe(0);
  });

  it('止损到价自动平仓', () => {
    const a = new Account(opts);
    const p = a.open('usdjpy', 'long', 10, 5, prices(100).usdjpy!.buy, 'd0');
    a.setExit(p.id, null, 90);
    const out = a.settle(prices(89), () => 0);
    expect(out.exits.length).toBe(1);
    expect(out.exits[0]!.reason).toBe('sl');
  });

  it('隔夜利息按名义仓位收付', () => {
    const a = new Account(opts);
    const p = a.open('usdjpy', 'long', 10, 5, prices(100).usdjpy!.buy, 'd0');
    const cashBefore = a.cash;
    const out = a.settle(prices(100), () => -0.001);
    expect(out.swaps.length).toBe(1);
    expect(out.swaps[0]!.amount).toBeCloseTo(-10 * 100.04 * 0.001, 6);
    expect(a.cash).toBeCloseTo(cashBefore - 10 * 100.04 * 0.001, 6);
    void p;
  });

  it('当日刚成交的仓位不计当日隔夜利息', () => {
    const a = new Account(opts);
    a.open('usdjpy', 'long', 10, 5, prices(100).usdjpy!.buy, 'd1'); // 今天开的
    const out = a.settle(prices(100), () => -0.001, 'd1');
    expect(out.swaps.length).toBe(0);
    const out2 = a.settle(prices(100), () => -0.001, 'd2'); // 隔了一天才收
    expect(out2.swaps.length).toBe(1);
  });

  it('挂单下单即校验杠杆与仓位', () => {
    const a = new Account(opts);
    expect(() => a.placeOrder('usdjpy', 'long', 'limit', 10, 999, 100, 'd0')).toThrow(/杠杆/);
    expect(() => a.placeOrder('usdjpy', 'long', 'limit', 0, 5, 100, 'd0')).toThrow(/仓位/);
    expect(() => a.placeOrder('usdjpy', 'sideways' as 'long', 'limit', 1, 5, 100, 'd0')).toThrow(/方向/);
    expect(a.orders.length).toBe(0);
  });

  it('深亏触发强平', () => {
    const a = new Account(opts);
    a.open('usdjpy', 'long', 100, 25, prices(100).usdjpy!.buy, 'd0');
    const out = a.settle(prices(80), () => 0);
    expect(out.liquidated.length).toBe(1);
    expect(a.positions.length).toBe(0);
  });

  it('净值达标判通关', () => {
    const a = new Account({ ...opts, startCash: 3000 });
    const out = a.settle(prices(100), () => 0);
    expect(out.won).toBe(true);
    expect(a.isWon).toBe(true);
  });

  it('存档往返恢复账户', () => {
    const a = new Account(opts);
    const p = a.open('usdjpy', 'long', 10, 5, prices(100).usdjpy!.buy, 'd0');
    a.placeOrder('usdjpy', 'short', 'limit', 5, 10, 160, 'd0');
    a.setExit(p.id, 120, 90);
    const b = new Account(opts);
    b.restore(a.save());
    expect(b.cash).toBe(a.cash);
    expect(b.positions).toEqual(a.positions);
    expect(b.orders).toEqual(a.orders);
  });

  it('救济金：现金极低且无持仓可领', () => {
    const a = new Account(opts);
    a.cash = 50;
    expect(a.relief()).toBe(150);
    expect(() => a.relief()).toThrow(/破产线/);
  });
});
