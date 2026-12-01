import { describe, expect, it } from 'vitest';
import { Market, Rng, SYMBOLS, SymbolMarket, symbolDef } from '../src/market.ts';

describe('Market 行情引擎', () => {
  it('初始价为起始价，买卖价按点差偏移', () => {
    const m = new SymbolMarket(symbolDef('usdjpy'), 42);
    expect(m.price).toBe(150);
    expect(m.buyPrice).toBeGreaterThan(m.price);
    expect(m.sellPrice).toBeLessThan(m.price);
    expect(m.buyPrice - m.price).toBeCloseTo(m.price * 0.0004, 10);
    expect(m.price - m.sellPrice).toBeCloseTo(m.price * 0.0004, 10);
  });

  it('tick 推进产生 K 线且收盘为正', () => {
    const m = new SymbolMarket(symbolDef('gbpusd'), 7);
    for (let i = 0; i < 30; i++) m.tick('');
    expect(m.history.length).toBe(30);
    for (const c of m.history) expect(c.close).toBeGreaterThan(0);
  });

  it('peek 预看不改真实行情，且第一根与真实下一根一致', () => {
    const m = new SymbolMarket(symbolDef('usdjpy'), 99);
    m.tick('');
    m.tick('');
    const before = m.save();
    const future = m.peek(3);
    expect(future.length).toBe(3);
    expect(m.save()).toEqual(before);
    const next = m.tick('');
    expect(next.close).toBeCloseTo(future[0]!.close, 10);
  });

  it('regime 会随时间切换', () => {
    const m = new SymbolMarket(symbolDef('eurusd'), 5);
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      m.tick('');
      seen.add(m.regime);
    }
    expect(seen.size).toBeGreaterThanOrEqual(2);
  });

  it('新闻注入的跳空在下一根生效且只生效一次', () => {
    const a = new SymbolMarket(symbolDef('usdjpy'), 3);
    const b = new SymbolMarket(symbolDef('usdjpy'), 3);
    a.tick('');
    b.tick('');
    a.injectGap(0.05);
    const gapped = a.tick('');
    const normal = b.tick('');
    expect(gapped.close).toBeGreaterThan(normal.close * 1.03);
    // 第二根起没有额外跳空：两台机器的单日收益率应一致（价格水平已分离）
    const a2 = a.tick('');
    const b2 = b.tick('');
    expect(a2.close / gapped.close).toBeCloseTo(b2.close / normal.close, 10);
  });

  it('peek 推演包含待生效跳空（预告不漏新闻冲击）', () => {
    const m = new SymbolMarket(symbolDef('usdjpy'), 21);
    m.tick('');
    m.injectGap(0.05); // 注入后未消费就 peek
    const future = m.peek(1);
    const noGap = new SymbolMarket(symbolDef('usdjpy'), 21);
    noGap.tick('');
    const plain = noGap.peek(1);
    expect(future[0]!.close).toBeGreaterThan(plain[0]!.close * 1.04);
    // peek 后真实行情未受影响
    expect(m.price).toBe(noGap.price);
  });

  it('save/restore 恢复后续走势一致（含待消费跳空）', () => {
    const a = new SymbolMarket(symbolDef('usdjpy'), 11);
    for (let i = 0; i < 10; i++) a.tick('');
    a.injectGap(0.03); // 注入后立刻存档（模拟当天收盘自动存档）
    const b = SymbolMarket.restore(a.save());
    const x = a.tick('');
    const y = b.tick('');
    expect(x.close).toBeCloseTo(y.close, 10);
  });

  it('Market 容器含三个品种且整体存取后走势一致', () => {
    const m = new Market(20260101);
    expect(m.all().length).toBe(3);
    const r = Market.restore(m.save());
    for (const def of SYMBOLS) {
      expect(r.get(def.id).price).toBe(m.get(def.id).price);
    }
    m.tickAll('');
    r.tickAll('');
    for (const def of SYMBOLS) {
      expect(r.get(def.id).price).toBeCloseTo(m.get(def.id).price, 10);
    }
  });

  it('Rng 同种子可复现', () => {
    const a = new Rng(7);
    const b = new Rng(7);
    for (let i = 0; i < 10; i++) expect(a.next()).toBe(b.next());
  });
});
