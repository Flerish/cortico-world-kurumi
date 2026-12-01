import { describeTools, type WorldDefinition } from 'cortico/world.ts';
import { KURUMI_DEFAULTS, type KurumiConfigSection } from './config.ts';
import { KURUMI_TOOL_DECLS, KurumiWorld } from './world.ts';

export const KURUMI: WorldDefinition<KurumiConfigSection> = {
  id: 'kurumi',
  label: '久留美 · FX 模拟交易',
  defaults: () => ({ ...KURUMI_DEFAULTS }),
  // `ctx.cfg` 是 `worlds.kurumi` 的活引用:热改的键现读即生效。
  create: (ctx) => new KurumiWorld({ cfg: ctx.cfg, timezone: ctx.timezone }),
  // 自描述:可能出现的全部工具与会推出的全部事件,不进提示词。
  describe: {
    tools: describeTools(KURUMI_TOOL_DECLS, {
      kurumi_market: { zh: '看模拟行情:当前价、最近若干根 K 线与已走的根数。', en: 'Read the virtual market: price, recent candles and tick count.' },
      kurumi_account: { zh: '查交易账户:现金、持仓、未实现盈亏、净值、保证金与保证金率。', en: 'Read the account: cash, positions, unrealized P/L, equity and margin.' },
      kurumi_open: { zh: '开仓:做多或做空,带仓位与杠杆。', en: 'Open a long or short position with size and leverage.' },
      kurumi_close: { zh: '按持仓编号平仓,把盈亏结算进现金。', en: 'Close a position by id, realizing its P/L.' },
      kurumi_tick: { zh: '手动推进一根 K 线(自动推进关闭时用)。', en: 'Advance one candle manually when auto ticks are off.' },
      kurumi_relief: { zh: '破产时领取救济金(需无持仓且资金低于起始的 10%)。', en: 'Claim relief cash when broke and flat.' },
    }),
    events: [
      { type: 'kurumi.started', description: { zh: '模拟交易开盘:起始资金、目标与行情起点。', en: 'Simulation opened: starting cash, goal and market start.' } },
      { type: 'kurumi.candle', description: { zh: '一根新 K 线收盘:价格、净值与保证金率。', en: 'A candle closed: price, equity and margin level.' } },
      { type: 'kurumi.margin_call', description: { zh: '保证金率跌破追缴线:提示补仓或减仓。', en: 'Margin level fell below the call line: top up or reduce.' } },
      { type: 'kurumi.liquidation', description: { zh: '保证金率跌破强平线:持仓被强制平仓。', en: 'Margin level fell below the liquidation line: positions force-closed.' } },
      { type: 'kurumi.won', description: { zh: '净资产达到通关目标。', en: 'Equity reached the goal.' } },
    ],
  },
};
