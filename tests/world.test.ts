import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolCallContext } from 'cortico/core/types.ts';
import { dryMountWorld, fakeWorldContext } from 'cortico/extensions/dry-mount.ts';
import { KURUMI } from '../src/definition.ts';
import { KURUMI_DEFAULTS, type KurumiConfigSection } from '../src/config.ts';
import { FakeHost } from './helpers/fake-host.ts';

let scratchDir: string;
beforeEach(() => { scratchDir = mkdtempSync(join(tmpdir(), 'kurumi-world-')); });
afterEach(() => rmSync(scratchDir, { recursive: true, force: true }));

const call = {} as ToolCallContext;

/** 造一个只改默认配置的定义，create() 拿到的就是自定义值。 */
function withDefaults(patch: Partial<KurumiConfigSection>) {
  return { ...KURUMI, defaults: () => ({ ...KURUMI_DEFAULTS, ...patch }) };
}

describe('Kurumi World', () => {
  it('干装载不报失败:装载器会接受它', async () => {
    const report = await dryMountWorld(KURUMI, { scratchDir });
    expect(report.failures).toEqual([]);
  });

  it('挂载时投一条 kurumi.started 事件,origin 是 internal', async () => {
    const def = withDefaults({ tickMs: 0 });
    const world = def.create(fakeWorldContext(def, { scratchDir }));
    const host = new FakeHost();
    await world.start(host);
    expect(host.events.map((e) => e.type)).toEqual(['kurumi.started']);
    expect(host.events[0].origin).toBe('internal');
    await world.stop();
  });

  it('六个工具都在，且开仓-查账-平仓链路通', async () => {
    const def = withDefaults({ tickMs: 0, startCash: 10000 });
    const world = def.create(fakeWorldContext(def, { scratchDir }));
    const tools = new Map(world.tools().map((t) => [t.name, t]));
    expect([...tools.keys()].sort()).toEqual([
      'kurumi_account', 'kurumi_close', 'kurumi_market',
      'kurumi_open', 'kurumi_relief', 'kurumi_tick',
    ].sort());

    const opened = await tools.get('kurumi_open')!.handler({ side: 'long', size: 10, leverage: 5 }, call);
    expect(opened).toContain('已开仓 #1');
    const account = await tools.get('kurumi_account')!.handler({}, call);
    expect(account).toContain('#1');
    expect(account).not.toContain('（无持仓）');
    const closed = await tools.get('kurumi_close')!.handler({ id: 1 }, call);
    expect(closed).toContain('已平仓 #1');
    await world.stop();
  });

  it('手动推进会生成 K 线并更新账户', async () => {
    const def = withDefaults({ tickMs: 0 });
    const world = def.create(fakeWorldContext(def, { scratchDir }));
    const host = new FakeHost();
    await world.start(host);
    const tick = world.tools().find((t) => t.name === 'kurumi_tick')!;
    const text = await tick.handler({}, call);
    expect(text).toContain('第 1 根 K 线');
    expect(host.events.some((e) => e.type === 'kurumi.candle')).toBe(true);
    await world.stop();
  });

  it('自动推进开启时按间隔推 K 线', async () => {
    const def = withDefaults({ tickMs: 20 });
    const world = def.create(fakeWorldContext(def, { scratchDir }));
    const host = new FakeHost();
    await world.start(host);
    await new Promise((r) => setTimeout(r, 70));
    await world.stop();
    expect(host.events.some((e) => e.type === 'kurumi.candle')).toBe(true);
  });

  it('关掉 tickEvent 后普通 K 线不推事件', async () => {
    const def = withDefaults({ tickMs: 0, tickEvent: false });
    const world = def.create(fakeWorldContext(def, { scratchDir }));
    const host = new FakeHost();
    await world.start(host);
    const tick = world.tools().find((t) => t.name === 'kurumi_tick')!;
    await tick.handler({}, call);
    expect(host.events.filter((e) => e.type === 'kurumi.candle')).toHaveLength(0);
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
