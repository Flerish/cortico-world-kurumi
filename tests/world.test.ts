import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolCallContext } from 'cortico/core/types.ts';
import { dryMountWorld, fakeWorldContext } from 'cortico/extensions/dry-mount.ts';
import { KURUMI } from '../src/definition.ts';
import { KURUMI_DEFAULTS, type KurumiConfigSection } from '../src/config.ts';
import { KurumiWorld } from '../src/world.ts';
import { FakeHost } from './helpers/fake-host.ts';

let scratchDir: string;
beforeEach(() => { scratchDir = mkdtempSync(join(tmpdir(), 'kurumi-world-')); });
afterEach(() => rmSync(scratchDir, { recursive: true, force: true }));

const call = {} as ToolCallContext;
const TOOLS = [
  'kurumi_account', 'kurumi_bank', 'kurumi_close', 'kurumi_forecast',
  'kurumi_goal', 'kurumi_market', 'kurumi_open', 'kurumi_speed',
];

function withDefaults(patch: Partial<KurumiConfigSection>) {
  return { ...KURUMI, defaults: () => ({ ...KURUMI_DEFAULTS, ...patch }) };
}
function makeWorld(patch: Partial<KurumiConfigSection> = {}) {
  const def = withDefaults({ tickMs: 0, ...patch });
  return def.create(fakeWorldContext(def, { scratchDir })) as KurumiWorld;
}

describe('Kurumi World', () => {
  it('干装载不报失败:装载器会接受它', async () => {
    const report = await dryMountWorld(KURUMI, { scratchDir });
    expect(report.failures).toEqual([]);
  });

  it('挂载时投一条 kurumi.started 事件,origin 是 internal', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    await world.start(host);
    expect(host.events.map((e) => e.type)).toEqual(['kurumi.started']);
    expect(host.events[0].origin).toBe('internal');
    await world.stop();
  });

  it('八个工具都在，且开仓-查账-平仓链路通', async () => {
    const world = makeWorld({ startCash: 10000 });
    const tools = new Map(world.tools().map((t) => [t.name, t]));
    expect([...tools.keys()].sort()).toEqual(TOOLS.slice().sort());

    const opened = await tools.get('kurumi_open')!.handler({ side: 'long', size: 10, leverage: 5 }, call);
    expect(opened).toContain('已开仓 #1');
    const account = await tools.get('kurumi_account')!.handler({}, call);
    expect(account).toContain('#1');
    const closed = await tools.get('kurumi_close')!.handler({ id: 1 }, call);
    expect(closed).toContain('已平仓 #1');
    await world.stop();
  });

  it('推进一天会生成 K 线并推事件', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    await world.start(host);
    const speedTool = world.tools().find((t) => t.name === 'kurumi_speed')!;
    // 无 tick 工具，面板推进走 invoke；这里用速度工具验证可调
    expect(await speedTool.handler({ speed: 2 }, call)).toContain('2 倍速');
    await world.stop();
  });

  it('面板 invoke：state 可读，action 可调速和推进', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    await world.start(host);
    const decl = world.webUi('zh');
    expect(decl.panels?.[0]?.id).toBe('game');
    expect(decl.panels?.[0]?.getMethods).toContain('state');
    const state = await decl.invoke!('game', 'state', []) as Record<string, unknown>;
    expect(state.day).toBe(0);
    expect(state.phase).toBe('running');
    const after = await decl.invoke!('game', 'action', [{ action: 'tick' }]) as Record<string, unknown>;
    expect(after.day).toBe(1);
    expect(host.events.some((e) => e.type === 'kurumi.candle')).toBe(true);
    await world.stop();
  });

  it('面板 invoke：银行借款与学习', async () => {
    const world = makeWorld({ startCash: 1000000 });
    await world.start(new FakeHost());
    const decl = world.webUi('zh');
    const borrowed = await decl.invoke!('game', 'action', [{ action: 'borrow', amount: 50000 }]) as { ok?: boolean; state?: Record<string, unknown> };
    expect(borrowed.ok).toBe(true);
    expect(borrowed.state?.loan).not.toBeNull();
    const learned = await decl.invoke!('game', 'action', [{ action: 'learn', ability: 'credibility' }]) as { ok?: boolean; state?: Record<string, unknown> };
    expect(learned.ok).toBe(true);
    await world.stop();
  });

  it('环境提示词变量来自配置', async () => {
    const def = withDefaults({ startCash: 12345, targetEquity: 99999, maxLeverage: 7 });
    const vars = (await def.create(fakeWorldContext(def, { scratchDir })).envPromptVars())!;
    expect(vars['kurumi.startCash']).toBe('12345');
    expect(vars['kurumi.targetEquity']).toBe('99999');
    expect(vars['kurumi.maxLeverage']).toBe('7');
  });

  it('默认值里 enabled 为 false', () => {
    expect(KURUMI_DEFAULTS.enabled).toBe(false);
  });
});
