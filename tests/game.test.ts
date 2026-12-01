import { describe, it, expect } from 'vitest';
import {
  Game, GAME_DEFAULTS, ABILITIES,
  type GameOptions, type AbilityId,
} from '../src/game.ts';

/** 固定随机序列：rollEvent 用 rng 判触发，这里默认给 1（绝不触发）。 */
const never = () => 1;
/** 总是触发事件：第一个 rng 给 0 触发，后续给具体值。 */
function alwaysEvent(values: number[] = []): () => number {
  const seq = [0, ...values];
  let i = 0;
  return () => seq[Math.min(i++, seq.length - 1)]!;
}

const opts = (patch: Partial<GameOptions> = {}): GameOptions => ({ ...GAME_DEFAULTS, ...patch });

describe('Game · 日推进与速度', () => {
  it('第 0 天、1 倍速、每天 10 秒', () => {
    const g = new Game(opts(), never);
    expect(g.day).toBe(0);
    expect(g.speed).toBe(1);
    expect(g.dayIntervalMs).toBe(10000);
  });

  it('倍速缩短间隔，暂停为 0', () => {
    const g = new Game(opts(), never);
    g.setSpeed(2); expect(g.dayIntervalMs).toBe(5000);
    g.setSpeed(5); expect(g.dayIntervalMs).toBe(2000);
    g.setSpeed(0); expect(g.dayIntervalMs).toBe(0);
  });

  it('推进一天更新行情与天数', () => {
    const g = new Game(opts({ startPrice: 100 }), never);
    const out = g.advanceDay('t');
    expect(out.day).toBe(1);
    expect(out.price).toBeGreaterThan(0);
    expect(g.snapshot.candles).toHaveLength(1);
  });
});

describe('Game · 通关与破产', () => {
  it('达标时进入 won 等待选择，且只报一次', () => {
    const g = new Game(opts({ startCash: 1000, targetEquity: 1000 }), never);
    const a = g.advanceDay('t'); // 没开仓，净值恒 1000 >= 目标 1000
    expect(a.won).toBe(true);
    expect(g.phase).toBe('won');
    g.continueAfterWin();
    expect(g.phase).toBe('running');
    const b = g.advanceDay('t');
    expect(b.won).toBe(false); // 继续玩后不再报通关
  });

  it('通关后可选结束游戏', () => {
    const g = new Game(opts({ startCash: 1000, targetEquity: 1000 }), never);
    g.advanceDay('t');
    g.finish();
    expect(g.phase).toBe('over');
    expect(g.advanceDay('t').day).toBe(2); // 结束后仍可推进但不改状态语义
  });

  it('连续 5 天净资产为负才破产，中间回正即清零', () => {
    const g = new Game(opts({ startCash: -100, bankruptDays: 5 }), never);
    for (let i = 0; i < 4; i++) g.advanceDay('t');
    expect(g.phase).toBe('running');
    expect(g.snapshot.negativeDays).toBe(4);
    g.account.cash = 100; // 回正
    g.advanceDay('t');
    expect(g.snapshot.negativeDays).toBe(0);
    expect(g.phase).toBe('running');
  });

  it('连续 5 天为负则破产', () => {
    const g = new Game(opts({ startCash: -100, bankruptDays: 5 }), never);
    let last;
    for (let i = 0; i < 5; i++) last = g.advanceDay('t');
    expect(last!.bankrupt).toBe(true);
    expect(last!.bankruptReason).toBe('negative');
    expect(g.phase).toBe('over');
  });

  it('学习能力可提高破产容忍天数', () => {
    const g = new Game(opts({ startCash: 1000000 }), never);
    expect(g.bankruptLimit).toBe(5);
    const r = g.learn('tolerance');
    expect(r.ok).toBe(true);
    expect(g.bankruptLimit).toBe(6);
  });
});

describe('Game · 银行', () => {
  it('借款入账，带利息与到期日', () => {
    const g = new Game(opts({ startCash: 1000 }), never);
    const q = g.loanQuote(100000);
    expect(q.ok).toBe(true);
    expect(q.dueDay).toBe(7);
    expect(q.rate).toBeGreaterThan(0);
    const r = g.borrow(100000);
    expect(r.ok).toBe(true);
    expect(g.snapshot.cash).toBe(101000);
    expect(g.snapshot.loan).not.toBeNull();
  });

  it('借得越多利率越低，区间 5%–10%', () => {
    const g = new Game(opts({ startCash: 1000 }), never);
    const small = g.loanQuote(1000);
    const big = g.loanQuote(200000);
    expect(small.rate!).toBeGreaterThan(0.099); // 借最少 ≈ 10%
    expect(small.rate!).toBeLessThanOrEqual(0.1);
    expect(big.rate!).toBeCloseTo(0.05, 6);   // 借满 = 5%
    expect(big.rate!).toBeLessThan(small.rate!);
    expect(g.loanQuote(200000).total!).toBeCloseTo(210000, 2); // 应还 = 本金 × (1+5%)
  });

  it('有未还清贷款时不能再借', () => {
    const g = new Game(opts({ startCash: 1000 }), never);
    g.borrow(50000);
    const r = g.borrow(50000);
    expect(r.ok).toBe(false);
    expect(r.message).toContain('不能再借');
  });

  it('超出额度拒绝', () => {
    const g = new Game(opts({ startCash: 1000 }), never);
    expect(g.borrow(999999).ok).toBe(false);
  });

  it('还款扣本金加利息，之后可再借', () => {
    const g = new Game(opts({ startCash: 1000 }), never);
    g.borrow(5000); // 借 5000，连本带利约 5513，现金 6000 够还
    const r = g.repay();
    expect(r.ok).toBe(true);
    expect(g.snapshot.loan).toBeNull();
    expect(g.snapshot.cash).toBeLessThan(6000);
    expect(g.borrow(10000).ok).toBe(true);
  });

  it('第 7 天到期未还则破产', () => {
    const g = new Game(opts({ startCash: 1000 }), never);
    g.borrow(100000);
    let last;
    for (let i = 0; i < 7; i++) last = g.advanceDay('t');
    expect(last!.loanDue).toBe(true);
    expect(last!.bankruptReason).toBe('loan');
    expect(g.phase).toBe('over');
  });

  it('期限内还清不会破产', () => {
    const g = new Game(opts({ startCash: 1000 }), never);
    g.borrow(5000);
    for (let i = 0; i < 3; i++) g.advanceDay('t');
    expect(g.repay().ok).toBe(true);
    for (let i = 0; i < 6; i++) g.advanceDay('t');
    expect(g.phase).toBe('running');
  });

  it('学习能力提高额度、延长期限、降低利率', () => {
    const g = new Game(opts({ startCash: 10000000 }), never);
    const limit0 = g.loanLimit, term0 = g.loanTerm, rate0 = g.loanRate;
    g.learn('loanLimit'); g.learn('loanTerm'); g.learn('interest');
    expect(g.loanLimit).toBeGreaterThan(limit0);
    expect(g.loanTerm).toBe(term0 + 1);
    expect(g.loanRate).toBeLessThan(rate0);
  });
});

describe('Game · 事件', () => {
  it('未触发时概率逐日叠加，触发后回落到基础值', () => {
    const g = new Game(opts({ eventChance: 0.5, eventStep: 0.25 }), never);
    expect(g.snapshot.eventChance).toBe(0.5);
    g.advanceDay('t'); // 不触发
    expect(g.snapshot.eventChance).toBe(0.75);
    g.advanceDay('t'); // 不触发
    expect(g.snapshot.eventChance).toBe(1);
    // 换一个必触发的随机源
    const g2 = new Game(opts({ eventChance: 0.5, eventStep: 0.05 }), () => 0);
    g2.advanceDay('t'); // 必触发：0 < 0.5
    expect(g2.snapshot.eventChance).toBe(0.5); // 回落到基础值 0.5
  });

  it('事件预告 1-3 天，可信度在 60-90%', () => {
    const g = new Game(opts({ eventChance: 1 }), alwaysEvent([0.5, 0.5]));
    const out = g.advanceDay('t');
    expect(out.forecast).not.toBeNull();
    expect(out.forecast!.day).toBeGreaterThanOrEqual(2);
    expect(out.forecast!.day).toBeLessThanOrEqual(4);
    expect(out.forecast!.credibility).toBeGreaterThanOrEqual(0.6);
    expect(out.forecast!.credibility).toBeLessThanOrEqual(0.9);
    expect(['up', 'down']).toContain(out.forecast!.direction);
  });

  it('学习可提高事件可信度，上限 90%', () => {
    const g = new Game(opts({ startCash: 10000000 }), never);
    expect(g.credibility).toBe(0.6);
    for (let i = 0; i < 10; i++) g.learn('credibility');
    const max = ABILITIES.find((a) => a.id === 'credibility')!.maxLevel;
    expect(g.level('credibility')).toBe(max);
    expect(g.credibility).toBe(0.9);
  });

  it('预告到期后核对方向，正确与否可查', () => {
    const g = new Game(opts({ eventChance: 1 }), alwaysEvent([0.5, 0.5]));
    const first = g.advanceDay('t');
    const f = first.forecast!;
    let resolved: ReturnType<typeof g.advanceDay>['resolved'] = [];
    for (let i = 0; i < 3 && resolved.length === 0; i++) {
      const d = g.advanceDay('t');
      resolved = d.resolved;
    }
    expect(resolved.length).toBeGreaterThan(0);
    expect(resolved[0]!.forecast.id).toBe(f.id);
    expect(['up', 'down']).toContain(resolved[0]!.actual);
    expect(typeof resolved[0]!.hit).toBe('boolean');
  });
});

describe('Game · 银行事件', () => {
  /** 走向概率给 0（必不触发，消耗 rng=0 但 0 < 0 为假），银行概率给 0（必触发）。 */
  const bankOnly = opts({ eventChance: 0, bankEventChance: 1, bankEventDays: 3 });

  it('银行事件独立触发，与走向预告无关', () => {
    // 走向 chance=0：rng 给 0.5 不触发；银行 chance=1：rng 给 0 触发
    const g = new Game(bankOnly, (() => { const seq = [0.5, 0, 0]; let i = 0; return () => seq[Math.min(i++, seq.length - 1)]!; })());
    const out = g.advanceDay('t');
    expect(out.forecast).toBeNull();
    expect(out.bankEvent).not.toBeNull();
    expect(['rateDown', 'limitUp', 'termUp']).toContain(out.bankEvent!.kind);
  });

  it('降息事件让新贷款利率更低，但不低于 5%', () => {
    const g = new Game(bankOnly, (() => { const seq = [0.5, 0, 0]; let i = 0; return () => seq[Math.min(i++, seq.length - 1)]!; })());
    // 强制降息：直接检查事件效果模型
    const before = g.loanQuote(1000).rate!;
    // 用 reflect 方式触发降息事件（选第一个模板 = rateDown）
    const event = { id: 1, kind: 'rateDown' as const, title: '银行降息', desc: '', value: 0.01, issuedDay: 0, untilDay: 3 };
    (g as unknown as { bankEvents: typeof event[] }).bankEvents.push(event);
    const after = g.loanQuote(1000).rate!;
    expect(after).toBeLessThan(before);
    expect(after).toBeGreaterThanOrEqual(0.05);
  });

  it('提额与延期事件提升新贷款条件', () => {
    const g = new Game(opts({ startCash: 1000 }), never);
    const limit0 = g.loanLimit, term0 = g.loanTerm;
    const store = (g as unknown as { bankEvents: Array<{ id: number; kind: string; value: number; issuedDay: number; untilDay: number; title: string; desc: string }> }).bankEvents;
    store.push({ id: 1, kind: 'limitUp', value: 0.2, issuedDay: 0, untilDay: 3, title: '', desc: '' });
    store.push({ id: 2, kind: 'termUp', value: 1, issuedDay: 0, untilDay: 3, title: '', desc: '' });
    expect(g.loanLimit).toBe(Math.round(limit0 * 1.2));
    expect(g.loanTerm).toBe(term0 + 1);
  });

  it('存量贷款条件在事件后不变化', () => {
    const g = new Game(opts({ startCash: 1000 }), never);
    g.borrow(50000);
    const loan = g.snapshot.loan!;
    const store = (g as unknown as { bankEvents: Array<{ id: number; kind: string; value: number; issuedDay: number; untilDay: number; title: string; desc: string }> }).bankEvents;
    store.push({ id: 1, kind: 'rateDown', value: 0.05, issuedDay: 0, untilDay: 3, title: '', desc: '' });
    expect(g.snapshot.loan).toEqual(loan); // 已借的贷款完全不变
  });

  it('银行事件到期后失效', () => {
    const g = new Game(opts({ startCash: 1000 }), never);
    const store = (g as unknown as { bankEvents: Array<{ id: number; kind: string; value: number; issuedDay: number; untilDay: number; title: string; desc: string }> }).bankEvents;
    store.push({ id: 1, kind: 'limitUp', value: 0.2, issuedDay: 0, untilDay: 2, title: '', desc: '' });
    expect(g.activeBankEvents).toHaveLength(1);
    g.advanceDay('t'); g.advanceDay('t'); // day=2
    expect(g.activeBankEvents).toHaveLength(1);
    g.advanceDay('t'); // day=3 > untilDay
    expect(g.activeBankEvents).toHaveLength(0);
  });
});
