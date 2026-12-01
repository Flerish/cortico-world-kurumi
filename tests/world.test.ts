import { beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KurumiWorld } from '../src/world.ts';
import { KURUMI_DEFAULTS } from '../src/config.ts';
import type { ToolDef } from 'cortico/core/types.ts';

/** 测试里只传一个参数调用工具 handler（第二参数是框架注入的上下文）。 */
function callTool(t: ToolDef, args: Record<string, unknown>): Promise<unknown> {
  return (t.handler as unknown as (a: Record<string, unknown>) => Promise<unknown>)(args);
}

function makeWorld() {
  const dir = mkdtempSync(join(tmpdir(), 'kurumi-test-'));
  const world = new KurumiWorld({
    cfg: { ...KURUMI_DEFAULTS, enabled: true, tickMs: 0 },
    timezone: 'Asia/Shanghai',
    dataDir: dir,
  });
  const host = { pushEvent: async () => {} } as never;
  return { world, dir, host };
}

let ctx: ReturnType<typeof makeWorld>;

describe('KurumiWorld 装配层', () => {
  beforeEach(() => {
    ctx = makeWorld();
  });

  it('主菜单状态与开局流程', async () => {
    const w = ctx.world;
    const invoke = (action: string, extra: Record<string, unknown> = {}) =>
      (w as unknown as { handleInvoke(panel: string, m: string, a: unknown[]): Promise<unknown> })
        .handleInvoke('game', 'action', [{ action, ...extra }]);

    const menu = (await invoke('toMenu')) as { state: { screen: string; hasSave: boolean } };
    expect(menu.state.screen).toBe('menu');
    expect(menu.state.hasSave).toBe(false);

    const noSave = (await invoke('loadGame')) as { ok: boolean };
    expect(noSave.ok).toBe(false);

    const fresh = (await invoke('newGame')) as { ok: boolean; state: { screen: string; day: number } };
    expect(fresh.ok).toBe(true);
    expect(fresh.state.screen).toBe('game');
    expect(fresh.state.day).toBe(0);

    const after = (await invoke('toMenu')) as { state: { hasSave: boolean } };
    expect(after.state.hasSave).toBe(true); // 开局即自动存档
  });

  it('对局中回主菜单可再返回，菜单期间对局挂起', async () => {
    const w = ctx.world;
    const invoke = (action: string, extra: Record<string, unknown> = {}) =>
      (w as unknown as { handleInvoke(panel: string, m: string, a: unknown[]): Promise<unknown> })
        .handleInvoke('game', 'action', [{ action, ...extra }]);
    await invoke('newGame');
    const menu = (await invoke('toMenu')) as { state: { screen: string; hasActive: boolean } };
    expect(menu.state.screen).toBe('menu');
    expect(menu.state.hasActive).toBe(true); // 对局还在
    const resumed = (await invoke('resume')) as { state: { screen: string } };
    expect(resumed.state.screen).toBe('game');
  });

  it('快照含多品种、点差与权益曲线', async () => {
    const w = ctx.world;
    const snap = (await (w as unknown as { handleInvoke(p: string, m: string, a: unknown[]): Promise<unknown> })
      .handleInvoke('game', 'state', [])) as {
      screen: string; symbols: Array<{ id: string; spreadRate: number; regime: string }>;
      candlesBy: Record<string, unknown[]>;
    };
    expect(snap.screen).toBe('menu'); // 未开局时是菜单
    await (w as unknown as { handleInvoke(p: string, m: string, a: unknown[]): Promise<unknown> })
      .handleInvoke('game', 'action', [{ action: 'newGame' }]);
    const s2 = (await (w as unknown as { handleInvoke(p: string, m: string, a: unknown[]): Promise<unknown> })
      .handleInvoke('game', 'state', [])) as {
      screen: string; symbols: Array<{ id: string; spreadRate: number; regime: string }>;
      candlesBy: Record<string, unknown[]>; equityHistory: unknown[];
    };
    expect(s2.screen).toBe('game');
    expect(s2.symbols.length).toBe(3);
    expect(s2.symbols.every((x) => x.spreadRate > 0)).toBe(true);
    expect(Object.keys(s2.candlesBy).length).toBe(3);
    expect(s2.equityHistory).toEqual([]);
  });

  it('工具开仓、部分平仓', async () => {
    const w = ctx.world;
    await (w as unknown as { handleInvoke(p: string, m: string, a: unknown[]): Promise<unknown> })
      .handleInvoke('game', 'action', [{ action: 'newGame' }]);
    const tools = w.tools();
    const open = tools.find((t) => t.name === 'kurumi_open')!;
    const r = (await callTool(open, { symbol: 'usdjpy', side: 'long', size: 10, leverage: 5 })) as string;
    expect(r).toContain('已开仓');
    const account = tools.find((t) => t.name === 'kurumi_account')!;
    const text = (await callTool(account, {})) as string;
    expect(text).toContain('#1');
    const close = tools.find((t) => t.name === 'kurumi_close')!;
    const r2 = (await callTool(close, { id: 1, size: 4 })) as string;
    expect(r2).toContain('部分');
    const text2 = (await callTool(account, {})) as string;
    expect(text2).toContain('仓位6');
  });

  it('挂单下撤与列表', async () => {
    const w = ctx.world;
    const invoke = (extra: Record<string, unknown>) =>
      (w as unknown as { handleInvoke(p: string, m: string, a: unknown[]): Promise<unknown> })
        .handleInvoke('game', 'action', [{ action: 'order', ...extra }]);
    await (w as unknown as { handleInvoke(p: string, m: string, a: unknown[]): Promise<unknown> })
      .handleInvoke('game', 'action', [{ action: 'newGame' }]);
    const placed = (await invoke({ op: 'place', kind: 'limit', symbol: 'usdjpy', side: 'long', size: 10, leverage: 5, price: 140 })) as { ok: boolean };
    expect(placed.ok).toBe(true);
    const listed = (await invoke({ op: 'list' })) as { ok: boolean; message: string };
    expect(listed.message).toContain('#1');
    const cancelled = (await invoke({ op: 'cancel', id: 1 })) as { ok: boolean };
    expect(cancelled.ok).toBe(true);
    const empty = (await invoke({ op: 'list' })) as { message: string };
    expect(empty.message).toContain('没有挂单');
  });

  it('推进一天后自动存档，读档恢复天数', async () => {
    const { world, dir } = ctx;
    const invoke = (action: string, extra: Record<string, unknown> = {}) =>
      (world as unknown as { handleInvoke(p: string, m: string, a: unknown[]): Promise<unknown> })
        .handleInvoke('game', 'action', [{ action, ...extra }]);
    await invoke('newGame');
    await invoke('tick');
    const savePath = join(dir, 'kurumi-save.json');
    expect(existsSync(savePath)).toBe(true);
    const raw = JSON.parse(readFileSync(savePath, 'utf8')) as { day: number };
    expect(raw.day).toBe(1);

    // 另一个实例从同一目录读档
    const world2 = new KurumiWorld({
      cfg: { ...KURUMI_DEFAULTS, enabled: true, tickMs: 0 },
      timezone: 'Asia/Shanghai',
      dataDir: dir,
    });
    const invoke2 = (action: string, extra: Record<string, unknown> = {}) =>
      (world2 as unknown as { handleInvoke(p: string, m: string, a: unknown[]): Promise<unknown> })
        .handleInvoke('game', 'action', [{ action, ...extra }]);
    const loaded = (await invoke2('loadGame')) as { ok: boolean; message: string };
    expect(loaded.ok).toBe(true);
    expect(loaded.message).toContain('第 1 天');
  });

  it('未开局时交易工具明确报错', async () => {
    const tools = ctx.world.tools();
    const open = tools.find((t) => t.name === 'kurumi_open')!;
    const r = (await callTool(open, { symbol: 'usdjpy', side: 'long', size: 1, leverage: 5 })) as string;
    expect(r).toContain('还没有开局');
  });

  it('kurumi_game 工具可查状态与存档', async () => {
    const { world } = ctx;
    const invoke = (action: string, extra: Record<string, unknown> = {}) =>
      (world as unknown as { handleInvoke(p: string, m: string, a: unknown[]): Promise<unknown> })
        .handleInvoke('game', 'action', [{ action, ...extra }]);
    await invoke('newGame');
    const tools = world.tools();
    const game = tools.find((t) => t.name === 'kurumi_game')!;
    const status = (await callTool(game, { action: 'status' })) as string;
    expect(status).toContain('第 0 天');
    const saved = (await callTool(game, { action: 'save' })) as string;
    expect(saved).toContain('已存档');
  });
});
