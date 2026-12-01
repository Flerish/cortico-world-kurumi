# cortico-world-kurumi

久留美是一个 Cortico World 扩展：在你的桌宠里开一个本地 FX 模拟交易盘。你（和你的 AI 助理）用虚拟资金看 K 线、做多做空、开杠杆、盯保证金率，赚到目标净资产即通关。所有数字都是游戏内的，不接真实市场、不用真钱、不构成投资建议。

## 玩法

- **时间**：一天一根 K 线，默认 10 秒。面板左上角按钮可暂停、1×、2×、5×。
- **通关**：净资产达到 2000 万（可配）时结算，可选择结束游戏或继续玩。
- **破产**：连续 5 天净资产为负，或贷款到期未还。游戏结束。
- **银行**：借得越多利率越低（借满 5%，借最少 10%）；7 天还款期，未还清不能再借，可提前还；面板直接显示到期应还总额。
- **事件**：走向预告每天 5% 概率触发，没触发就逐日叠加，触发后回落；预告未来 1-3 天走势，可信度 60-90%（未必准确）。
- **银行事件**：与走向预告独立触发，降息 / 提额 / 延期，只在事件期间新办贷款生效，已借到的条件不变。
- **学习**：花游戏内金钱升级能力——事件可信度、贷款额度、还款期限、利率、破产容忍天数。
- **教程**：面板左上角「教程」按钮，用大白话解释所有术语。

## 文件

| 文件 | 内容 |
|---|---|
| `src/market.ts` | 行情引擎：确定性 K 线、种子复现、预看未来 |
| `src/account.ts` | 账户引擎：双向开仓、杠杆、保证金、强平 |
| `src/game.ts` | 游戏状态机：日推进、速度、破产、贷款、事件、学习 |
| `src/world.ts` | World 装配：八个工具、七个事件、面板数据接口、定时器 |
| `src/config.ts` | 配置段与 WebUI 配置组 |
| `src/webui/client.ts` | 面板：K 线图、账户、持仓、银行、学习、结算卡 |
| `tests/` | 行情、账户、规则、World 四层单测 |

## 工具

`kurumi_market` / `kurumi_account` / `kurumi_open` / `kurumi_close` / `kurumi_speed` / `kurumi_bank` / `kurumi_forecast` / `kurumi_goal`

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
