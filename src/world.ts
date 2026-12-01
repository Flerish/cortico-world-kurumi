/** 久留美 FX 模拟交易 World：行情心跳、账户工具、追缴与强平事件。 */
import { fileURLToPath } from 'node:url';
import type { ToolDef, World, WorldWebUiDecl, WorldHost } from 'cortico/core/types.ts';
import { nowIso } from 'cortico/core/util.ts';
import type { Language } from 'cortico/core/language.ts';
import { kurumiConfigGroup, type KurumiConfigSection } from './config.ts';
import { Account, type Side, type TickOutcome } from './account.ts';
import { Market } from './market.ts';

const ENV_PROMPT_FILE = fileURLToPath(new URL('./ENV_PROMPT.md', import.meta.url));

export interface KurumiWorldOptions {
  /** `worlds.kurumi` 的活引用。 */
  cfg: KurumiConfigSection;
  timezone: string;
}

/** 全部工具声明；define 里的 describe 与 tools() 都取它。 */
export const KURUMI_TOOL_DECLS: ReadonlyArray<Omit<ToolDef, 'handler'>> = [
  {
    name: 'kurumi_market',
    description: 'Read the virtual FX market: current price, recent candles and the running tick count.',
    tags: ['read'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        candles: { type: 'number', description: 'How many recent candles to show (1-30).' },
      },
      required: [],
    },
  },
  {
    name: 'kurumi_account',
    description: 'Read the trading account: cash, positions, unrealized P/L, equity, used margin and margin level.',
    tags: ['read'],
    parameters: { type: 'object', additionalProperties: false, properties: {}, required: [] },
  },
  {
    name: 'kurumi_open',
    description: 'Open a leveraged position in the virtual market: long or short, with size and leverage.',
    tags: ['write'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        side: { type: 'string', enum: ['long', 'short'], description: 'long = buy, short = sell.' },
        size: { type: 'number', description: 'Notional position size in game units.' },
        leverage: { type: 'number', description: 'Leverage multiplier, up to the configured maximum.' },
      },
      required: ['side', 'size', 'leverage'],
    },
  },
  {
    name: 'kurumi_close',
    description: 'Close one position by its id, realizing its P/L into cash.',
    tags: ['write'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'number', description: 'Position id from kurumi_account.' },
      },
      required: ['id'],
    },
  },
  {
    name: 'kurumi_tick',
    description: 'Advance the market by one candle manually. Useful when auto ticks are off.',
    tags: ['write'],
    parameters: { type: 'object', additionalProperties: false, properties: {}, required: [] },
  },
  {
    name: 'kurumi_relief',
    description: 'Claim relief cash when broke (no positions and cash below 10% of the starting amount).',
    tags: ['write'],
    parameters: { type: 'object', additionalProperties: false, properties: {}, required: [] },
  },
];

export class KurumiWorld implements World {
  readonly id = 'kurumi';

  private readonly market: Market;
  private readonly account: Account;
  private host: WorldHost | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly opts: KurumiWorldOptions) {
    const cfg = opts.cfg;
    this.market = new Market({
      seed: cfg.seed, startPrice: cfg.startPrice,
      volatility: cfg.volatility, drift: cfg.drift,
    });
    this.account = new Account({
      startCash: cfg.startCash, targetEquity: cfg.targetEquity,
      maxLeverage: cfg.maxLeverage, maintenanceRate: cfg.maintenanceRate,
      liquidationRate: cfg.liquidationRate, reliefCash: cfg.reliefCash,
    });
  }

  envPromptVars(): Record<string, string> {
    return {
      'kurumi.startCash': String(this.opts.cfg.startCash),
      'kurumi.targetEquity': String(this.opts.cfg.targetEquity),
      'kurumi.maxLeverage': String(this.opts.cfg.maxLeverage),
    };
  }

  tools(): ToolDef[] {
    return [
      this.marketTool(), this.accountTool(), this.openTool(),
      this.closeTool(), this.tickTool(), this.reliefTool(),
    ];
  }

  webUi(language?: Language): WorldWebUiDecl {
    return {
      config: [kurumiConfigGroup(language ?? 'zh')],
      promptDocs: [
        {
          key: 'worlds.kurumi.envPrompt',
          title: '久留美 · 环境提示词',
          description: '模拟交易 World 进 system 前缀的那一段。',
          path: ENV_PROMPT_FILE,
          role: 'envPrompt',
          vars: [
            { name: 'kurumi.startCash', description: '起始资金。' },
            { name: 'kurumi.targetEquity', description: '通关目标。' },
            { name: 'kurumi.maxLeverage', description: '最大杠杆。' },
          ],
        },
      ],
    };
  }

  async start(host: WorldHost): Promise<void> {
    this.host = host;
    await host.pushEvent({
      type: 'kurumi.started',
      ts: nowIso(this.opts.timezone),
      source: this.id,
      origin: 'internal',
      senderKey: this.id,
      text: `模拟交易已开盘：起始资金 ${this.opts.cfg.startCash}，目标 ${this.opts.cfg.targetEquity}，行情从 ${this.opts.cfg.startPrice} 开始。`,
    });
    const tickMs = this.opts.cfg.tickMs;
    if (tickMs > 0) {
      this.timer = setInterval(() => { void this.advance(); }, tickMs);
    }
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.host = null;
  }

  /** 推进一步行情并结算，按结果投递事件。 */
  private async advance(): Promise<TickOutcome> {
    const candle = this.market.tick(nowIso(this.opts.timezone));
    const outcome = this.account.settle(candle.close);
    const host = this.host;
    if (host) {
      if (this.opts.cfg.tickEvent || outcome.marginCall || outcome.liquidated.length > 0 || outcome.won) {
        const text = this.outcomeText(outcome);
        await host.pushEvent({
          type: outcome.liquidated.length > 0 ? 'kurumi.liquidation'
            : outcome.won ? 'kurumi.won'
            : outcome.marginCall ? 'kurumi.margin_call'
            : 'kurumi.candle',
          ts: candle.ts,
          source: this.id,
          origin: 'internal',
          senderKey: this.id,
          text,
        }, { trigger: outcome.liquidated.length > 0 || outcome.won || outcome.marginCall ? 'flush' : 'debounce' });
      }
    }
    return outcome;
  }

  private outcomeText(o: TickOutcome): string {
    const parts = [`第 ${this.market.history.length} 根 K 线收盘 ${o.price.toFixed(2)}`];
    parts.push(`净值 ${o.snapshot.equity.toFixed(2)}，保证金率 ${Number.isFinite(o.snapshot.marginLevel) ? o.snapshot.marginLevel.toFixed(3) : '无持仓'}`);
    if (o.marginCall) parts.push('保证金不足，请补充或减仓。');
    if (o.liquidated.length > 0) parts.push(`${o.liquidated.length} 笔持仓被强制平仓。`);
    if (o.won) parts.push(`已达到目标 ${this.opts.cfg.targetEquity}，通关！`);
    return parts.join('；') + '。';
  }

  private marketTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[0]!,
      handler: async (args) => {
        const n = Math.min(30, Math.max(1, Number(args.candles) || 5));
        const recent = this.market.recent(n);
        const lines = recent.map((c) => `#${c.index} ${c.ts.slice(11, 19)} 开${c.open.toFixed(2)} 高${c.high.toFixed(2)} 低${c.low.toFixed(2)} 收${c.close.toFixed(2)}`);
        return `当前价 ${this.market.price.toFixed(2)}，已走 ${this.market.history.length} 根 K 线。\n${lines.join('\n')}`;
      },
    };
  }

  private accountTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[1]!,
      handler: async () => {
        const s = this.account.snapshot(this.market.price);
        const pos = s.positions.length
          ? s.positions.map((p) => `#${p.id} ${p.side} 仓位${p.size} 杠杆${p.leverage}× 开仓价${p.openPrice.toFixed(2)} 保证金${((p.size * p.openPrice) / p.leverage).toFixed(2)}`).join('\n')
          : '（无持仓）';
        const level = Number.isFinite(s.marginLevel) ? s.marginLevel.toFixed(3) : '无持仓';
        return `现金 ${s.cash.toFixed(2)}，未实现 ${s.unrealized.toFixed(2)}，净值 ${s.equity.toFixed(2)}，占用保证金 ${s.usedMargin.toFixed(2)}，保证金率 ${level}。\n持仓：\n${pos}`;
      },
    };
  }

  private openTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[2]!,
      handler: async (args) => {
        try {
          const p = this.account.open(
            String(args.side) as Side,
            Number(args.size), Number(args.leverage),
            this.market.price, nowIso(this.opts.timezone),
          );
          return `已开仓 #${p.id}：${p.side} ${p.size} @ ${p.openPrice.toFixed(2)}，${p.leverage}× 杠杆。当前价 ${this.market.price.toFixed(2)}。`;
        } catch (e) {
          return `开仓失败：${(e as Error).message}`;
        }
      },
    };
  }

  private closeTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[3]!,
      handler: async (args) => {
        try {
          const pnl = this.account.close(Number(args.id), this.market.price);
          return `已平仓 #${Number(args.id)} @ ${this.market.price.toFixed(2)}，盈亏 ${pnl.toFixed(2)}。`;
        } catch (e) {
          return `平仓失败：${(e as Error).message}`;
        }
      },
    };
  }

  private tickTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[4]!,
      handler: async () => {
        const o = await this.advance();
        return this.outcomeText(o);
      },
    };
  }

  private reliefTool(): ToolDef {
    return {
      ...KURUMI_TOOL_DECLS[5]!,
      handler: async () => {
        try {
          const cash = this.account.relief();
          return `已领取救济金，当前现金 ${cash.toFixed(2)}。`;
        } catch (e) {
          return `领取失败：${(e as Error).message}`;
        }
      },
    };
  }
}
