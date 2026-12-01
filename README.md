# cortico-world-kurumi

久留美是一个 Cortico World 扩展：在你的桌宠里开一个本地 FX 模拟交易盘。你（和你的 AI 助理）用虚拟资金看 K 线、做多做空、开杠杆、盯保证金率，赚到目标净资产即通关。所有数字都是游戏内的，不接真实市场、不用真钱、不构成投资建议。

## 它做什么

- 本地生成虚拟行情：确定性随机游走，按 tick 推 K 线，种子可复现。
- 保证金交易：双向开仓、可调杠杆、逐 tick 结算未实现盈亏。
- 风险机制：保证金率跌破追缴线提醒补仓，跌破强平线强制平仓；破产且空仓可领救济金。
- 通关：净资产达到目标值触发 `kurumi.won` 事件。

## 文件

| 文件 | 内容 |
|---|---|
| `src/definition.ts` | `WorldDefinition`:id、label、默认配置、`create()`、`describe` |
| `src/config.ts` | 配置段类型、默认值、WebUI 配置组 |
| `src/market.ts` | 行情引擎：K 线生成、种子复现 |
| `src/account.ts` | 账户引擎：开平仓、保证金、追缴、强平、救济 |
| `src/world.ts` | `World` 实现：工具、事件、定时器、`webUi()` |
| `src/ENV_PROMPT.md` | 给 AI 的操盘助理说明，进 system 前缀 |
| `tests/` | 干装载、事件、账户与行情引擎单测 |

## 工具

- `kurumi_market`：看当前价、最近 K 线、已走根数
- `kurumi_account`：查现金、持仓、未实现盈亏、净值、保证金率
- `kurumi_open`：开仓（long/short + 仓位 + 杠杆）
- `kurumi_close`：按编号平仓
- `kurumi_tick`：手动推一根 K 线（自动推进关闭时用）
- `kurumi_relief`：破产救济金

## 安装与验证

WebUI「扩展」页从本机目录安装本包，重启进程后在扩展页激活「久留美」。配置项在 `worlds.kurumi.*`，`enabled` 默认 false，需显式打开。

```bash
# 包内
corepack pnpm install
pnpm typecheck && pnpm test

# Cortico checkout 根
pnpm describe:extension <包目录>
pnpm check:extension <包目录>
```
