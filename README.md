# cortico-world-kurumi

久留美是一个 Cortico World 扩展：在你的桌宠里开一个本地 FX 模拟交易盘。你（和你的 AI 助理）用虚拟资金看 K 线、做多做空、开杠杆、盯保证金率，赚到目标净资产即通关。所有数字都是游戏内的，不接真实市场、不用真钱、不构成投资建议。

## 玩法

- **主菜单**：放手一搏（开新游戏）/ 再接再厉（读取存档）/ 规则详情。每天收盘与每次操作后自动存档。
- **时间**：一天一根 K 线，默认 10 秒。面板左上角按钮可暂停、1×、2×、5×。
- **行情**：三个货币对（USD/JPY、EUR/USD、GBP/USD），各有波动特征、点差与隔夜利息；行情随机切换趋势 / 震荡 / 剧烈三种市况，剧烈时可能日内跳空。
- **交易**：双向开仓、杠杆、部分平仓、加仓摊平、限价 / 止损挂单、止盈止损；点差是每笔交易的真实成本，隔夜利息持仓每天收付。
- **通关**：净资产达到 2000 万（可配）时结算，可选择结束游戏或继续玩。
- **破产**：连续 5 天净资产为负，或贷款到期未还。游戏结束。
- **银行**：借得越多利率越低（借满 5%，借最少 10%）；7 天还款期，未还清不能再借，可提前还；面板直接显示到期应还总额。
- **事件**：走向预告（1-3 天方向 + 可信度 60-90%）、银行事件（降息 / 提额 / 延期，仅新贷款享受）、新闻事件（宣布明日跳空，方向不对玩家公开）三者独立掷骰。
- **学习**：花游戏内金钱升级能力——事件可信度、贷款额度、还款期限、利率、破产容忍天数。
- **教程**：主菜单「规则详情」与面板「教程」按钮，用大白话解释所有术语。

## 文件

| 文件 | 内容 |
|---|---|
| `src/market.ts` | 行情引擎：多品种、regime 状态机、点差、跳空注入、种子复现、预看未来 |
| `src/account.ts` | 账户引擎：多品种持仓、部分平仓、加仓、挂单撮合、止盈止损、隔夜利息 |
| `src/game.ts` | 游戏状态机：日推进、走向预告、银行事件、新闻跳空、存档序列化 |
| `src/world.ts` | World 装配：十个工具、八个事件、面板数据接口、存档落盘 |
| `src/config.ts` | 配置段与 WebUI 配置组 |
| `src/webui/client.ts` | 面板：主菜单、品种页签、K 线 / 权益曲线、持仓、挂单、银行、学习 |
| `tests/` | 行情、账户、规则、World 四层单测 |

## 工具

`kurumi_market` / `kurumi_account` / `kurumi_open` / `kurumi_close` / `kurumi_orders` / `kurumi_speed` / `kurumi_bank` / `kurumi_forecast` / `kurumi_goal` / `kurumi_game`

## 安装与验证

WebUI「扩展」页从本机目录安装本包，重启进程后在扩展页激活「久留美」。配置在 `worlds.kurumi.*`，`enabled` 默认 false。

```bash
# 包内
corepack pnpm install
node scripts/build-webui.mjs   # 打包面板到 dist/webui.js
pnpm typecheck && pnpm test

# Cortico checkout 根
pnpm describe:extension <包目录>
pnpm check:extension <包目录>
```

改了面板源码后必须重跑 `build:webui`；改了工具、事件或环境提示词后必须重跑 `describe:extension`。
