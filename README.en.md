<p align="center"><img src="assets/logo.svg" width="88" height="88" alt="Steam Card Helper"></p>
<h1 align="center">Steam Card Helper</h1>
<p align="center">See which cards you need, what they cost, and which badge gives you the cheapest XP.</p>
<p align="center">
  <a href="https://raw.githubusercontent.com/yuguanghang516/steam-card-helper/main/steam-card-helper.user.js"><strong>Install or update</strong></a> ·
  <a href="https://steamcommunity.com/my/badges/">My badges</a> ·
  <a href="https://github.com/yuguanghang516/steam-card-helper/issues">Report an issue</a> ·
  <a href="README.md">简体中文</a>
</p>

![The scan panel showing complete sets, regular and foil prices, and missing quotes](docs/preview.png)

*Version 2.5.4 running with simulated games, holdings and prices.*

## Get started

1. Install [Tampermonkey](https://www.tampermonkey.net/) and [the userscript](https://raw.githubusercontent.com/yuguanghang516/steam-card-helper/main/steam-card-helper.user.js).
2. Sign in to Steam, open [your badges](https://steamcommunity.com/my/badges/) and click **Steam 补卡助手** in the bottom right.
3. Click **Scan**. On paginated profiles, choose **This page** or **All pages**. Leave **Net drops** blank to check prices without estimating drops.

| Goal | Control |
| --- | --- |
| Find complete sets | **Ready only** separates regular and foil sets and excludes maxed badges. |
| Spend less on missing cards | Sort by **Buy cost ↑** and open the Market links to verify listings. |
| Level up efficiently | Sort by **XP cost ↑** to include the value of cards you already own. |
| Compare crafting with selling | Enter the expected net proceeds from selling your crafting drops in CNY. |

## Why sell when the missing card costs only ¥0.40?

In the screenshot, the regular 星港物语 set needs one ¥0.40 card. Crafting also consumes a card you could sell for an estimated ¥0.15 after fees. With net drops of ¥0.52, the difference is **¥0.52 − ¥0.40 − ¥0.15 = −¥0.03**. Selling comes out ahead by ¥0.03. If you want the badge, that is the estimated cost of 100 XP.

## Prices and refreshes

Buy costs use the lowest listing for each missing card. A missing quote leaves the set unpriced. Sale estimates use one copy of each owned card consumed by crafting, less fees. Actual proceeds may vary. Foreign prices retain their original currency with CNY estimates when [exchange rates](https://www.exchangerate-api.com/docs/free) are available.

Every scan rechecks ownership. **Refresh prices** bypasses the 60-minute quote cache. If Steam rate-limits requests, the helper keeps results collected so far.

## Recent changes

- **2.5.4** Foil labels now sit below game titles so the title can use the full column width.
- **2.5.3** Unexpected page redirects stop pagination, preserve earlier results and leave progress below 100%.
- A failed main Market query leaves cached quotes until expiry. A successful manual refresh clears previous quotes for the game, including individual card searches, so unavailable offers stay unpriced.

## Offline tests

Run `node --test` from the repository root with Chrome, Edge or Chromium installed. Tests use simulated Steam pages without signing in. For a custom browser path in Bash, run `CHROME_PATH=/path/to/chromium node --test`.
