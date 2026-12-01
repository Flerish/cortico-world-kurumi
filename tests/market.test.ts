import { describe, it, expect } from 'vitest';
import { Market } from '../src/market.ts';

const opts = { seed: 42, startPrice: 100, volatility: 0.02, drift: 0 };

describe('Market', () => {
  it('未出 K 线时当前价等于起始价', () => {
    expect(new Market(opts).price).toBe(100);
  });

  it('同一种子生成同一段行情', () => {
    const a = new Market(opts);
    const b = new Market(opts);
    for (let i = 0; i < 10; i++) { a.tick('t'); b.tick('t'); }
    expect(a.history.map((c) => c.close)).toEqual(b.history.map((c) => c.close));
  });

  it('波动不超过设定幅度，且高低价包住开收', () => {
    const m = new Market(opts);
    for (let i = 0; i < 50; i++) {
      const open = m.price;
      const c = m.tick('t');
      expect(c.open).toBeCloseTo(open, 6);
      expect(Math.abs(c.close / c.open - 1)).toBeLessThanOrEqual(0.02 + 1e-9);
      expect(c.high).toBeGreaterThanOrEqual(Math.max(c.open, c.close));
      expect(c.low).toBeLessThanOrEqual(Math.min(c.open, c.close));
    }
  });

  it('漂移为正时整体偏涨', () => {
    const m = new Market({ ...opts, seed: 7, volatility: 0.01, drift: 0.005 });
    for (let i = 0; i < 30; i++) m.tick('t');
    expect(m.price).toBeGreaterThan(opts.startPrice);
  });

  it('recent 返回最后 n 根', () => {
    const m = new Market(opts);
    for (let i = 0; i < 5; i++) m.tick('t');
    expect(m.recent(2).map((c) => c.index)).toEqual([4, 5]);
  });
});
