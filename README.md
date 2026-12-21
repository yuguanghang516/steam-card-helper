<p align="center"><img src="assets/logo.svg" width="88" height="88" alt="Steam Card Helper"></p>
<h1 align="center">Steam 补卡助手</h1>
<p align="center">在 Steam 徽章页看清还缺哪几张卡、补齐要花多少钱，以及先合哪套升级更省钱。</p>
<p align="center">
  <a href="https://raw.githubusercontent.com/yuguanghang516/steam-card-helper/main/steam-card-helper.user.js"><img alt="安装或更新脚本" src="https://img.shields.io/badge/安装或更新-油猴脚本-66c0f4?style=for-the-badge&labelColor=1b2838"></a>
</p>
<p align="center">
  <a href="https://steamcommunity.com/my/badges/">打开我的徽章</a> ·
  <a href="#开始使用">使用方法</a> ·
  <a href="https://github.com/yuguanghang516/steam-card-helper/issues">反馈问题</a> ·
  <a href="README.en.md">English</a>
</p>

![补卡助手在同一张表中展示已集齐、缺卡、闪亮卡和待核价的卡组](docs/preview.png)

*2.5.4 脚本运行截图。游戏名、持卡情况和价格均为模拟数据。*

## 开始使用

1. 给浏览器装好 [Tampermonkey](https://www.tampermonkey.net/)，然后[安装补卡助手](https://raw.githubusercontent.com/yuguanghang516/steam-card-helper/main/steam-card-helper.user.js)。
2. 登录 Steam，打开[我的徽章](https://steamcommunity.com/my/badges/)，点击右下角的 **Steam 补卡助手**。
3. 点击 **扫描**。有多页徽章时，可选「当前页」或「全部徽章页」。只想查缺卡和价格，留空「预计掉落到手」即可。

| 想做什么 | 在面板里怎么找 |
| --- | --- |
| 看哪些徽章能直接合成 | 点「只看已齐」。普通卡和闪亮卡分开统计，满级徽章不参与推荐。 |
| 花最少的钱补齐一套 | 选「买卡花费升序」，从缺卡明细打开市场，核对挂单。 |
| 找升级成本最低的卡组 | 选「攒经验性价比」，比较每 100 XP 的成本。已有卡也算在内。 |
| 比较合成和卖卡 | 填写预计合成掉落物卖出后能到手的金额，再看「合成差额」。 |

## 补卡只要 ¥0.40，为什么还建议卖卡？

看图里的「星港物语」普通卡。补齐要花 **¥0.40**，合成还会消耗一张预计能卖到手 **¥0.15** 的卡。假设掉落物卖出后到手 **¥0.52**，合成差额就是 **¥0.52 − ¥0.40 − ¥0.15 = −¥0.03**。

只看钱，卖卡预计多拿 3 分。如果你想升级，这 3 分就是换取 100 XP 的估算成本。掉落价值由你填写，实际成交价可能不同。

<details>
<summary><strong>报价从哪来？为什么有时显示「待核价」？</strong></summary>

补卡按最低在售价估算。散卡参考按合成要消耗的已有卡各一张，扣除市场费用后估算。缺卡中有一张查不到有效报价，整套就会显示「待核价」。外币保留原价，汇率可用时通过 [ExchangeRate-API](https://www.exchangerate-api.com/docs/free) 折算成人民币。

每次扫描都会重新核对持卡情况。市场报价最多缓存 60 分钟，勾选「重新取价」可跳过缓存。Steam 限流时会保留已取得的结果，稍后再试即可。

</details>

<details>
<summary><strong>近期更新与离线测试</strong></summary>

- **2.5.4** 闪亮标签移到游戏名下方，给标题留出整列宽度。
- **2.5.3** 翻页跳回错误页码时停止翻页，保留已读徽章，进度条不再误报 100%。
- 重新取价时，游戏市场主查询失败会保留原缓存至过期。主查询成功后清除该游戏旧报价，包括按卡名查询的缓存，避免下一次扫描又显示旧价。

在仓库根目录运行 <code>node --test</code>。测试使用模拟页面和本地 Chrome、Edge 或 Chromium，无需登录 Steam。自定义浏览器路径可在 Bash 中运行 <code>CHROME_PATH=/path/to/chromium node --test</code>。

</details>
