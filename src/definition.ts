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
      kurumi_market: { zh: '看模拟行情:当前价、最近 K 线与当前天数。', en: 'Read the virtual market: price, recent candles and day.' },
      kurumi_account: { zh: '查账户:现金、持仓、盈亏、净值、保证金率、贷款。', en: 'Read the account: cash, positions, P/L, equity, margin and loan.' },
      kurumi_open: { zh: '开仓:做多或做空,带仓位与杠杆。', en: 'Open a long or short position with size and leverage.' },
      kurumi_close: { zh: '按持仓编号平仓,把盈亏结算进现金。', en: 'Close a position by id, realizing its P/L.' },
      kurumi_speed: { zh: '调速:暂停、1 倍、2 倍、5 倍(1 倍时一天 10 秒)。', en: 'Set speed: pause, 1x, 2x or 5x (10s per day at 1x).' },
      kurumi_bank: { zh: '银行:贷款报价、借款、还款、学习提升能力。', en: 'Bank: quote or take a loan, repay, or learn an ability.' },
      kurumi_forecast: { zh: '读事件预告:未来哪几天涨跌与可信度。', en: 'Read the event forecast: predicted days and credibility.' },
      kurumi_goal: { zh: '通关后选择结束游戏或继续玩。', en: 'After winning, finish the game or keep playing.' },
    }),
    events: [
      { type: 'kurumi.started', description: { zh: '模拟交易开盘。', en: 'Simulation opened.' } },
      { type: 'kurumi.candle', description: { zh: '新一天收盘:价格、净值与保证金率。', en: 'A new day closed: price, equity and margin.' } },
      { type: 'kurumi.margin_call', description: { zh: '保证金率跌破追缴线。', en: 'Margin level fell below the call line.' } },
      { type: 'kurumi.liquidation', description: { zh: '保证金率跌破强平线，持仓被强平。', en: 'Positions force-closed below the liquidation line.' } },
      { type: 'kurumi.forecast', description: { zh: '事件触发:预告未来 1-3 天走势与可信度。', en: 'An event fired: a 1-3 day forecast with credibility.' } },
      { type: 'kurumi.won', description: { zh: '达成 2000 万目标，等待玩家选结束或继续。', en: 'Goal reached; waiting to finish or continue.' } },
      { type: 'kurumi.bankrupt', description: { zh: '破产:连续负资产或贷款逾期，游戏结束。', en: 'Bankrupt: sustained negative equity or overdue loan.' } },
    ],
  },
};
