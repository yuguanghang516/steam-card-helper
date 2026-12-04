# Steam 补卡助手 / Steam Card Helper

> 中文优先 | Chinese first, English below

## 中文

**Steam 补卡助手** 是一个 Tampermonkey 油猴脚本，帮你在 Steam 徽章页一键算清楚：哪些徽章值得合成，哪些直接卖散卡更划算。

### 功能

- 扫描徽章页全部卡牌徽章（普通 + 闪亮）
- 抓详情页拿每张卡的拥有状态
- 从 Steam 市场批量取价（自动换算人民币）
- 算每套徽章的买卡成本、已有散卡卖价、合成掉落到手价
- 给出建议：**值得合** / **卖散卡**，按买卡花费从低到高排序

### 安装

1. 浏览器装好 [Tampermonkey](https://www.tampermonkey.net/)
2. 点这里安装：[steam-card-helper.user.js](https://raw.githubusercontent.com/yuguanghang516/steam-card-helper/main/steam-card-helper.user.js)
3. 打开 Steam 徽章页 `https://steamcommunity.com/my/badges`，点右下角「补卡助手」→「扫描」

更新：Tampermonkey 里点「检查更新」即可拉取新版。

### 决策逻辑

- 合成掉落：1 表情 + 1 背景，约 ¥0.60，市场价到手约 ¥0.51（已扣 15% 手续费）
- 值得合，当且仅当：`合成到手 - 买卡成本 > 直接卖散卡`
- 否则卖散卡更划算，不要为了 ¥0.51 的掉落烧掉好几块钱的散卡

### 注意

- 市场搜索只认英文游戏名，脚本内部用英文名定价，界面显示中文
- 闪亮卡价格是普通卡的 10-20 倍，脚本会区分普通卡和闪亮卡
- `*` 表示该价格是同游戏均价估算，不是精确价
- 首次扫描约 2 分钟（会限流保护），缓存命中约 5 秒

---

## English

**Steam Card Helper** is a Tampermonkey userscript that scans your Steam badges page and tells you which badges are worth crafting and which are better sold as loose cards.

### Features

- Scans all trading card badges (regular + foil)
- Fetches card ownership from each badge detail page
- Batch-fetches prices from the Steam Community Market (converted to CNY)
- Calculates buy cost, loose-card sell value, and crafting drop value per set
- Recommends **Craft** / **Sell loose cards**, sorted by buy cost ascending

### Install

1. Install [Tampermonkey](https://www.tampermonkey.net/)
2. Install here: [steam-card-helper.user.js](https://raw.githubusercontent.com/yuguanghang516/steam-card-helper/main/steam-card-helper.user.js)
3. Open your Steam badges page `https://steamcommunity.com/my/badges`, click the "补卡助手" button at the bottom right, then "扫描" (Scan)

Updates: Click "Check for updates" in Tampermonkey to pull the latest version.

### Crafting logic

- Crafting drops: 1 emoticon + 1 background, about ¥0.60 gross, about ¥0.51 net after the 15% market fee
- Worth crafting if and only if: `net drop value - buy cost > loose-card sell value`
- Otherwise, selling the loose cards is more profitable — don't burn several yuan of cards for a ¥0.51 drop

### Notes

- Market search only accepts English game names; the script prices in English internally and displays in Chinese
- Foil cards cost 10-20x regular cards; the script distinguishes foil from regular
- `*` means the price is an average estimate for the same game, not an exact price
- First scan takes about 2 minutes (rate-limit protected); cached scans take about 5 seconds
