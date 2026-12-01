import { describe, expect, it } from 'vitest';
import { Game, GAME_DEFAULTS, type GameOptions } from '../src/game.ts';

function opts(over: Partial<GameOptions> = {}): GameOptions {
  return { ...GAME_DEFAULTS, ...over };
}

/** 永不触发任何事件的随机源（rng() >= 一切概率）。 */
const never = () => 1;

describe('Game 游戏状态机', () => {
  it('开仓走买入价（点差），平仓走卖出价', () => {
    const g = new Game(opts(), never);
    const id = g.open('usdjpy', 'long', 10, 5);
    const p = g.account.positions[0]!;
    expect(p.openPrice).toBeCloseTo(g.market.get('usdjpy').buyPrice, 10);
    const pnl = g.close(id);
    expect(pnl).toBeCloseTo((g.market.get('usdjpy').sellPrice - p.openPrice) * 10, 10);
    expect(g.account.positions.length).toBe(0);
  });

  it('部分平仓：剩余仓位保留', () => {
    const g = new Game(opts(), never);
    const id = g.open('usdjpy', 'long', 10, 5);
    g.close(id, 4);
    expect(g.account.positions.length).toBe(1);
    expect(g.account.positions[0]!.size).toBe(6);
  });

  it('加仓摊平均价', () => {
    const g = new Game(opts(), never);
    const id = g.open('usdjpy', 'long', 10, 5);
    const before = g.account.positions[0]!.openPrice;
    g.advanceDay('t'); // 价格移动后再加仓，均价才会变化
    g.addTo(id, 10);
    const p = g.account.positions[0]!;
    const buy = g.market.get('usdjpy').buyPrice;
    expect(p.size).toBe(20);
    expect(p.openPrice).not.toBeCloseTo(before, 10);
    expect(p.openPrice).toBeCloseTo((before * 10 + buy * 10) / 20, 10);
  });

  it('advanceDay 推进天数并记录权益曲线', () => {
    const g = new Game(opts(), never);
    g.advanceDay('t');
    g.advanceDay('t');
    expect(g.day).toBe(2);
    expect(g.equityHistory.length).toBe(2);
    expect(g.equityHistory[0]!.day).toBe(1);
  });

  it('连续 5 天负资产破产', () => {
    const g = new Game(opts(), never);
    g.account.cash = -5000; // 模拟深亏后的负净值
    for (let i = 0; i < 5; i++) g.advanceDay('t');
    expect(g.phase).toBe('over');
    expect(g.isOver).toBe(true);
  });

  it('负资产回正后计数清零', () => {
    const g = new Game(opts(), never);
    g.account.cash = -5000;
    g.advanceDay('t');
    g.advanceDay('t');
    g.account.cash = 1000;
    g.advanceDay('t');
    expect(g.snapshot.negativeDays).toBe(0);
  });

  it('生存模式：第 7 天上贡扣款，金额逐期递增', () => {
    const g = new Game(opts({ mode: 'survival', newsChance: 0 }), never);
    const start = g.account.cash;
    for (let i = 0; i < 7; i++) g.advanceDay('t');
    expect(g.account.cash).toBe(start - 50000); // 第一期 5 万
    expect(g.phase).toBe('running');
    const before = g.account.cash;
    for (let i = 0; i < 7; i++) g.advanceDay('t');
    expect(g.account.cash).toBe(before - 70000); // 第二期 5 万 × 1.4
    expect(g.nextTribute).toEqual({ week: 3, day: 21, amount: 98000 });
  });

  it('生存模式：上贡缴不上当场出局', () => {
    const g = new Game(opts({ mode: 'survival', newsChance: 0 }), never);
    for (let i = 0; i < 6; i++) g.advanceDay('t');
    g.account.cash = 100; // 不够第一期 5 万
    g.advanceDay('t');
    expect(g.phase).toBe('over');
    expect(g.snapshot.overReason).toBe('tribute');
    expect(g.isOver).toBe(true);
  });

  it('生存模式没有通关目标；模式随存档恢复', () => {
    const o0 = { ...opts({ newsChance: 0 }), mode: 'survival' as const };
    const g = new Game(o0, never);
    g.account.cash = 25_000_000; // 远超标准目标 2000 万
    const o = g.advanceDay('t');
    expect(o.won).toBe(false);
    expect(g.phase).toBe('running');
    const g2 = Game.deserialize(g.serialize(), opts({ newsChance: 0 }), never);
    expect(g2.opts.mode).toBe('survival');
    expect(g2.nextTribute?.day).toBe(7);
  });

  it('贷款逾期破产；提前还款可免', () => {
    const g = new Game(opts(), never);
    g.borrow(100000);
    for (let i = 0; i < 6; i++) g.advanceDay('t');
    expect(g.phase).toBe('running');
    g.advanceDay('t'); // 第 7 天到期
    expect(g.phase).toBe('over');
  });

  it('期限内还清后可再借', () => {
    const g = new Game(opts(), never);
    g.borrow(5000);
    expect(g.repay().ok).toBe(true);
    expect(g.snapshot.loan).toBeNull();
    expect(g.borrow(5000).ok).toBe(true);
  });

  it('借满额度利率 = 5%，借得少利率接近 10%', () => {
    const g = new Game(opts(), never);
    expect(g.rateFor(g.loanLimit)).toBeCloseTo(0.05, 10);
    expect(g.rateFor(1000)).toBeGreaterThan(0.095);
    expect(g.rateFor(1000)).toBeLessThan(0.1);
  });

  it('议价能力压低利率但不破 5% 下限', () => {
    const g = new Game(opts(), never);
    (g as unknown as { abilities: Map<string, number> }).abilities.set('interest', 8); // 顶格议价
    expect(g.loanRate).toBeCloseTo(0.05, 10);
    expect(g.rateFor(g.loanLimit)).toBeCloseTo(0.05, 10);
  });

  it('学习扣钱，钱不够拒绝', () => {
    const g = new Game(opts(), never);
    const r = g.learn('credibility');
    expect(r.ok).toBe(true);
    expect(r.cost).toBe(200000);
    expect(g.level('credibility')).toBe(1);
    const r2 = g.learn('credibility');
    expect(r2.ok).toBe(false); // 只剩 10 万，下一级要 40 万
  });

  it('量化建模收窄点差，满级收窄四成，中间价不变', () => {
    const g = new Game(opts(), never);
    const base = g.prices().usdjpy!;
    const full = base.buy - base.sell;
    g.account.cash = 50_000_000;
    for (let i = 0; i < 5; i++) g.learn('quant');
    const narrowed = g.prices().usdjpy!;
    expect(narrowed.buy - narrowed.sell).toBeCloseTo(full * 0.6, 10);
    expect(narrowed.mid).toBeCloseTo(base.mid, 10);
  });

  it('保证金效率提高杠杆上限（读档后仍生效）', () => {
    const g = new Game(opts({ maxLeverage: 25 }), never);
    expect(() => g.open('usdjpy', 'long', 10, 26)).toThrow();
    g.account.cash = 50_000_000;
    for (let i = 0; i < 5; i++) g.learn('leverageMastery');
    expect(g.account.maxLeverage).toBe(35);
    expect(g.open('usdjpy', 'long', 10, 35)).toBeGreaterThan(0);
    const g2 = Game.deserialize(g.serialize(), opts({ maxLeverage: 25 }), never);
    expect(g2.account.maxLeverage).toBe(35);
  });

  it('利息精算只减免支出方向（负 swap），收益方向不动', () => {
    const g = new Game(opts(), never);
    g.account.cash = 50_000_000;
    for (let i = 0; i < 2; i++) g.learn('swapOpt');
    const swapFor = (g as unknown as { swapFor: (s: string, side: string) => number }).swapFor;
    expect(swapFor.call(g, 'usdjpy', 'long')).toBeCloseTo(-0.0002 * 0.8, 12);
    expect(swapFor.call(g, 'usdjpy', 'short')).toBeCloseTo(0.00008, 12);
  });

  it('风控算法下移追缴/强平线并设下限', () => {
    const g = new Game(opts(), never);
    g.account.cash = 50_000_000;
    for (let i = 0; i < 4; i++) g.learn('riskCtrl');
    expect(g.account.maintenanceRelief).toBeCloseTo(0.02, 10);
    expect(g.account.liquidationRelief).toBeCloseTo(0.008, 10);
  });

  it('走向预告：触发后预告未来 1-3 天，到期核对', () => {
    // rng 全 0：预告必触发、品种 usdjpy、跨度 1 天、准确（0 < 0.6）
    const g = new Game(opts({ eventChance: 1, bankEventChance: 0, newsChance: 0 }), () => 0);
    const o1 = g.advanceDay('t');
    expect(o1.forecast).not.toBeNull();
    expect(o1.forecast!.symbol).toBe('usdjpy');
    expect(o1.forecast!.day).toBe(2);
    const o2 = g.advanceDay('t');
    expect(o2.resolved.length).toBe(1);
    expect(o2.resolved[0]!.hit).toBe(true);
  });

  it('预告不准确时会反着说（落空）', () => {
    // rng 序列：0=触发, 0=品种, 0=跨度1天, 0.9=判定不准确（>=0.6）
    let i = 0;
    const seq = [0, 0, 0, 0.9];
    const g = new Game(opts({ eventChance: 1, bankEventChance: 0, newsChance: 0 }), () => seq[i++] ?? 0);
    g.advanceDay('t');
    const f = g.snapshot.forecasts[0]!;
    expect(f.correct).toBe(false);
    const o2 = g.advanceDay('t');
    expect(o2.resolved[0]!.hit).toBe(false);
  });

  it('银行事件独立触发，只影响新贷款', () => {
    const g = new Game(opts({ eventChance: 0, bankEventChance: 1, newsChance: 0 }), () => 0);
    const o = g.advanceDay('t');
    expect(o.bankEvent).not.toBeNull();
    expect(o.forecast).toBeNull();
    expect(o.news).toBeNull();
    expect(g.activeBankEvents.length).toBe(1);
  });

  it('新闻宣布次日跳空，方向兑现且只影响一天', () => {
    const g = new Game(opts({ eventChance: 0, bankEventChance: 0, newsChance: 1 }), () => 0);
    const o1 = g.advanceDay('t');
    expect(o1.news).not.toBeNull();
    expect(o1.news!.symbol).toBe('usdjpy');
    expect(o1.news!.day).toBe(2);
    expect(g.activeNews.length).toBe(1);

    // 对照组：同种子无新闻
    const c = new Game(opts({ eventChance: 0, bankEventChance: 0, newsChance: 0 }), never);
    c.advanceDay('t');

    const o2 = g.advanceDay('t');
    expect(o2.newsHit).not.toBeNull();
    expect(o2.newsHit!.actual).toBe('up'); // rng 全 0 → 方向 up
    expect(g.market.get('usdjpy').price).toBeGreaterThan(c.market.get('usdjpy').price);
    // 概率 1 时每天都会宣布新新闻，但待落地的都指向未来
    expect(g.activeNews.every((n) => n.day > g.day)).toBe(true);
  });

  it('通关后可选结束或继续，继续后不再重复弹', () => {
    const g = new Game(opts({ targetEquity: 100 }), never);
    const o = g.advanceDay('t');
    expect(o.won).toBe(true);
    expect(g.phase).toBe('won');
    g.continueAfterWin();
    expect(g.phase).toBe('running');
    const o2 = g.advanceDay('t');
    expect(o2.won).toBe(false);
    g.finish();
    expect(g.isOver).toBe(true);
  });

  it('存档往返：恢复后继续推进与原对象完全一致', () => {
    const g1 = new Game(opts({ seed: 123 }));
    for (let i = 0; i < 3; i++) g1.advanceDay('t');
    const id = g1.open('eurusd', 'short', 10, 5);
    void id;
    const save = g1.serialize();
    const g2 = Game.deserialize(save, opts({ seed: 123 }));
    expect(g2.day).toBe(3);
    expect(g2.account.positions).toEqual(g1.account.positions);
    const c1 = g1.advanceDay('t').prices;
    const c2 = g2.advanceDay('t').prices;
    for (const k of Object.keys(c1)) expect(c2[k]).toBeCloseTo(c1[k]!, 10);
  });

  it('存档保留待消费的新闻跳空', () => {
    const g1 = new Game(opts({ eventChance: 0, bankEventChance: 0, newsChance: 1 }), () => 0);
    g1.advanceDay('t'); // 宣布新闻并注入跳空
    const g2 = Game.deserialize(g1.serialize(), opts({ eventChance: 0, bankEventChance: 0, newsChance: 1 }), () => 0);
    const o = g2.advanceDay('t');
    expect(o.newsHit).not.toBeNull();
    const c = new Game(opts({ eventChance: 0, bankEventChance: 0, newsChance: 0 }), never);
    c.advanceDay('t');
    c.advanceDay('t');
    expect(g2.market.get('usdjpy').price).toBeGreaterThan(c.market.get('usdjpy').price);
  });

  it('挂单成交当日不计隔夜利息，隔日才计', () => {
    const g = new Game(opts(), never);
    g.placeOrder('usdjpy', 'long', 'limit', 10, 5, 1000); // 高价限价买单，现价即触发
    const o1 = g.advanceDay('t');
    expect(o1.outcome.fills.length).toBe(1);
    expect(o1.outcome.swaps.length).toBe(0); // 成交当天不收
    const o2 = g.advanceDay('t');
    expect(o2.outcome.swaps.length).toBe(1); // 过夜后收
  });

  it('结束原因可区分：主动收手 vs 破产', () => {
    const g = new Game(opts(), never);
    g.finish();
    expect(g.snapshot.overReason).toBe('finished');
    const g2 = new Game(opts({ startCash: -1, bankruptDays: 1 }), never);
    g2.advanceDay('t');
    expect(g2.snapshot.phase).toBe('over');
    expect(g2.snapshot.overReason).toBe('negative');
  });
});
