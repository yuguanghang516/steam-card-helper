# Steam 补卡助手 / Steam Card Helper

Steam 补卡助手是一个适用于 Tampermonkey 的脚本。它在 Steam 徽章页显示已集齐的卡组、下一次可合成的等级和补卡成本。

## 安装与使用

1. 安装 [Tampermonkey](https://www.tampermonkey.net/)。
2. 安装 [steam-card-helper.user.js](https://raw.githubusercontent.com/yuguanghang516/steam-card-helper/main/steam-card-helper.user.js)。
3. 打开 [Steam 徽章页](https://steamcommunity.com/my/badges/)，点击右下角的「Steam 补卡助手」，然后点击「扫描」。

扫描会读取当前页所有已加载的徽章，包括需要滚动才能看到的行。Steam 提供分页时，可以选「当前页」或「全部徽章页」。「重新取价」在所选范围内跳过市场报价缓存，每次扫描都会重新核对持有情况。

普通徽章与闪亮徽章分别统计。普通游戏徽章一般最多合成 5 次，闪亮游戏徽章合成 1 次。尚可升级的徽章会显示下一级，已满级的徽章不会计入补卡建议或经验成本。部分活动徽章的规则不同，可在 Steam 的徽章详情页核实。[Steam 集换式卡牌说明](https://steamcommunity.com/tradingcards/faq)

### 2.5.3 更新

- 扫描全部徽章页时，如果 Steam 跳到非预期页码，助手会停止翻页，保留已读取的徽章并提示异常，进度条不会显示 100%。
- 选择「重新取价」后，如果某个游戏的市场主查询失败，旧缓存会保留到原有效期结束。主查询成功后会清除该游戏的旧报价（含按卡名缓存的报价），缺卡查询失败或没有有效挂单时，补卡成本显示「待核价」，下一轮扫描也不再沿用旧报价。

### 怎样看报价

- 「补卡」按每张缺卡的 Steam 最低在售价估算。缺少任意一张的报价时，整套显示「待核价」。确认了商品名称的卡片可打开对应挂单页，其余卡片打开按游戏和卡名筛选的市场搜索。
- 「散卡参考」是合成将消耗的已有卡各一张，按同价挂售并扣除 Steam 返回的费用估算。实际成交取决于市场。
- 「预计掉落到手」可留空。填入金额后，合成差额按「掉落到手 − 补卡成本 − 散卡参考」计算。经验成本按每 100 XP 计算，包含补卡成本与被消耗卡牌的参考价值，填了掉落净值后再减去该金额。
- 市场报价最多缓存 60 分钟。外币仍显示原价，可用的汇率来自 [ExchangeRate-API](https://www.exchangerate-api.com/docs/free)，折算结果为人民币参考值。Steam 市场限流时会保留已核对的徽章和已取得的报价。

## English

Steam Card Helper is a Tampermonkey userscript for tracking completed card sets, badge levels, and the cost of buying missing cards.

1. Install [Tampermonkey](https://www.tampermonkey.net/) and [the userscript](https://raw.githubusercontent.com/yuguanghang516/steam-card-helper/main/steam-card-helper.user.js).
2. Open [your Steam badges](https://steamcommunity.com/my/badges/) and click **Steam 补卡助手**, then **Scan**.
3. If the Steam page has pagination, choose **This page** or **All pages**. **Refresh prices** bypasses cached Market quotes. Ownership is checked on every scan.

Regular and foil badges are tracked separately. Earned craft counts show the next level or maxed status. Completed sets remain visible if Steam limits Market requests.

Buy costs use the lowest listed price for each missing card. The sell column estimates what the cards consumed by crafting could yield at those ask prices after the listed fees. Enter an optional net drop estimate to compare crafting with selling. Foreign prices are shown in their original currency and converted to CNY when a rate is available.

### Changes in 2.5.3

- If Steam redirects an all-pages scan to an unexpected page number, the helper stops paging, keeps the badges already read, and reports an incomplete scan without showing 100% progress.
- **Refresh prices** preserves cached quotes until their original expiry if the game's main Market query fails. A successful main query clears old quotes for that game, including per-card searches, so subsequent scans do not reuse stale quotes when no valid offer is returned or a follow-up search fails.

## 测试 / Tests

在仓库根目录运行 `node --test` 即可执行离线回归测试。测试使用本机无头 Chrome、Edge 或 Chromium，并通过模拟的 Steam 页面和市场数据离线运行，无需登录 Steam 或访问外网。如果浏览器不在默认路径，可通过 `CHROME_PATH` 指定可执行文件路径。以下是 Bash 示例。

```bash
CHROME_PATH=/path/to/chromium node --test
```

Run `node --test` from the repository root for offline browser regressions. Tests launch a local headless Chrome, Edge, or Chromium against simulated Steam pages and Market responses, requiring no Steam login or network access. Set `CHROME_PATH` if the browser executable is in a custom location (for example, `CHROME_PATH=/path/to/chromium node --test`).
