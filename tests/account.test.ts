import { describe, it, expect } from 'vitest';
import { Account, type AccountOptions } from '../src/account.ts';

const opts: AccountOptions = {
  startCash: 1000, targetEquity: 5000,
  maxLeverage: 25, maintenanceRate: 0.05, liquidationRate: 0.02,
  reliefCash: 500,
};

describe('Account', () => {
  it('初始无持仓，保证金率为无穷', () => {
    const s = new Account(opts).snapshot(100);
    expect(s.cash).toBe(1000);
    expect(s.equity).toBe(1000);
    expect(s.usedMargin).toBe(0);
    expect(s.marginLevel).toBe(Number.POSITIVE_INFINITY);
  });

  it('开多仓占用保证金，涨了有浮盈', () => {
    const a = new Account(opts);
    const p = a.open('long', 50, 10, 100, 't'); // 保证金 = 50*100/10 = 500
    expect(a.cash).toBe(500);
    expect(p.id).toBe(1);
    expect(a.unrealizedAt(110)).toBe(500);
  });

  it('保证金不足时拒绝开仓', () => {
    const a = new Account(opts);
    expect(() => a.open('long', 200, 10, 100, 't')).toThrow(/保证金不足/);
  });

  it('做空在下跌时盈利，上涨时亏损', () => {
    const a = new Account({ ...opts, startCash: 10000 });
    a.open('short', 10, 5, 100, 't');
    expect(a.unrealizedAt(90)).toBe(100);
    expect(a.unrealizedAt(110)).toBe(-100);
  });

  it('平仓把盈亏结算进现金', () => {
    const a = new Account({ ...opts, startCash: 10000 });
    a.open('long', 10, 5, 100, 't');
    expect(a.cash).toBe(9800); // 占用 200 保证金
    const pnl = a.close(1, 110);
    expect(pnl).toBe(100);
    expect(a.cash).toBe(10000 + 100);
    expect(a.positions).toHaveLength(0);
  });

  it('保证金率跌破强平线时全部强平', () => {
    const a = new Account({ ...opts, startCash: 10000, liquidationRate: 0.05 });
    a.open('long', 100, 10, 100, 't'); // 保证金 1000，现金 9000
    const out = a.settle(90); // 浮亏 1000，净值 9000，保证金率 9 → 未破
    expect(out.liquidated).toHaveLength(0);
    // 极端示例：用高杠杆小缓冲
    const b = new Account({ ...opts, startCash: 1000, liquidationRate: 0.5 });
    b.open('long', 50, 10, 100, 't'); // 保证金 500，现金 500
    const out2 = b.settle(90); // 浮亏 500，净值 0，保证金率 0 < 0.5
    expect(out2.liquidated).toHaveLength(1);
    expect(b.positions).toHaveLength(0);
  });

  it('追缴线触发但不强平', () => {
    const a = new Account({ ...opts, startCash: 1000, maintenanceRate: 0.6, liquidationRate: 0.1 });
    a.open('long', 50, 10, 100, 't'); // 保证金 500，现金 500
    const out = a.settle(97); // 浮亏 150，净值 350，保证金率 0.7 → 不触发
    expect(out.marginCall).toBe(false);
    const out2 = a.settle(96); // 浮亏 200，净值 300，保证金率 0.6 → 等于不算破
    expect(out2.marginCall).toBe(false);
    const out3 = a.settle(95); // 浮亏 250，净值 250，保证金率 0.5 < 0.6
    expect(out3.marginCall).toBe(true);
    expect(out3.liquidated).toHaveLength(0);
  });

  it('达到目标净值时通关', () => {
    const a = new Account({ ...opts, startCash: 1000, targetEquity: 2000 });
    a.open('long', 20, 5, 100, 't'); // 保证金 400，现金 600
    const out = a.settle(170); // 浮盈 70*20 = 1400，净值 2000
    expect(out.won).toBe(true);
    expect(a.isWon).toBe(true);
  });

  it('破产且空仓时可领救济金', () => {
    const a = new Account(opts);
    a.cash = 50;
    expect(a.relief()).toBe(550);
    expect(() => a.relief()).toThrow(/破产线/); // 领完已超门槛，不能再领
  });

  it('有持仓时不能领救济金', () => {
    const a = new Account({ ...opts, startCash: 10000 });
    a.open('long', 10, 5, 100, 't');
    expect(() => a.relief()).toThrow(/持仓/);
  });

  it('杠杆越界与非法方向被拒绝', () => {
    const a = new Account({ ...opts, startCash: 10000 });
    expect(() => a.open('long', 10, 0, 100, 't')).toThrow(/杠杆/);
    expect(() => a.open('long', 10, 999, 100, 't')).toThrow(/杠杆/);
    expect(() => a.open('sideways' as never, 10, 5, 100, 't')).toThrow(/方向/);
  });
});
