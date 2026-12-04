// ==UserScript==
// @name         Steam 补卡助手 - Steam Card Helper
// @namespace    https://github.com/yuguanghang516/steam-card-helper
// @version      2.3.0
// @description  Steam 徽章补卡助手：扫描徽章页、算补卡成本与合成盈亏。Steam badge helper: scan badges, calculate card costs and crafting profit.
// @description:zh  Steam 徽章补卡助手：扫描徽章页、算补卡成本与合成盈亏
// @description:en  Steam badge helper: scan badges, calculate card costs and crafting profit
// @author       yuguanghang516
// @match        https://steamcommunity.com/id/*/badges*
// @match        https://steamcommunity.com/profiles/*/badges*
// @match        https://steamcommunity.com/my/badges*
// @run-at       document-idle
// @noframes
// @grant        none
// @updateURL    https://raw.githubusercontent.com/yuguanghang516/steam-card-helper/main/steam-card-helper.user.js
// @downloadURL  https://raw.githubusercontent.com/yuguanghang516/steam-card-helper/main/steam-card-helper.user.js
// ==/UserScript==

(() => {
  'use strict';

  const origin = 'https://steamcommunity.com';
  const profilePath = /^\/(?:id\/[^/]+|profiles\/\d+|my)\/badges\/?$/;
  if (location.origin !== origin || !profilePath.test(location.pathname) ||
      document.getElementById('steam-card-helper-v2')) return;

  const ownerPath = location.pathname.replace(/\/badges\/?$/, '');
  const maxPages = 30;
  const priceTtl = 20 * 60 * 1000;
  const cacheKey = 'steam-card-helper:market:v2';
  const panelKey = 'steam-card-helper:panel:v2';
  const fxCacheKey = 'steam-card-helper:fx:v2';

  // 合成经济（来自修复版 v2.2，勿删）：
  // 合成一套徽章掉 1 表情 + 1 背景，市场价合计约 ¥0.60（毛价），
  // 扣掉 Steam 市场 15% 手续费，到手约 ¥0.51。
  const DROP_VALUE = 0.60;
  const FEE = 0.15;
  const DROP_NET = DROP_VALUE * (1 - FEE); // ¥0.51

  const currencies = {
    1: { code: 'USD', symbol: /^\s*(?:US\s*)?\$\s*([\d,.]+)\s*$/ },
    2: { code: 'GBP', symbol: /^\s*£\s*([\d,.]+)\s*$/ },
    3: { code: 'EUR', symbol: /^\s*€?\s*([\d,.]+)\s*€?\s*$/ },
    8: { code: 'JPY', symbol: /^\s*[¥￥]\s*([\d,.]+)\s*$/, whole: true },
    23: { code: 'CNY', symbol: /^\s*(?:CN\s*)?[¥￥]\s*([\d,.]+)\s*$/ },
  };

  const clean = (value) => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const money = (quote) => new Intl.NumberFormat('zh-CN', {
    style: 'currency', currency: quote.code, currencyDisplay: 'code',
  }).format(quote.units / (quote.code === 'JPY' ? 1 : 100));

  // ══════════════ 汇率：人民币换算（扫描开始时 await，失败用备用汇率） ══════════════
  // 备用汇率：USD 7.2、EUR 8.4、GBP 9.8、JPY 0.048（均为 1 单位外币 = X 元人民币）
  let fxRates = { USD: 7.2, EUR: 8.4, GBP: 9.8, JPY: 0.048, CNY: 1 };
  let fxLive = false;
  async function loadFx() {
    try {
      const cached = JSON.parse(localStorage.getItem(fxCacheKey) || 'null');
      if (cached && Date.now() - cached.t < 24 * 3600e3 && cached.rates) {
        fxRates = cached.rates;
        fxLive = true;
        return;
      }
    } catch {}
    try {
      const r = await fetch('https://open.er-api.com/v6/latest/USD', { signal: AbortSignal.timeout(8000) });
      const j = await r.json();
      const rates = j && j.rates;
      if (rates && typeof rates.CNY === 'number' && rates.CNY > 1 && rates.CNY < 20) {
        const cnyPerUsd = rates.CNY;
        fxRates = {
          USD: cnyPerUsd,
          EUR: rates.EUR ? cnyPerUsd / rates.EUR : 8.4,
          GBP: rates.GBP ? cnyPerUsd / rates.GBP : 9.8,
          JPY: rates.JPY ? cnyPerUsd / rates.JPY : 0.048,
          CNY: 1,
        };
        fxLive = true;
        try { localStorage.setItem(fxCacheKey, JSON.stringify({ t: Date.now(), rates: fxRates })); } catch {}
      }
    } catch {}
  }
  // 把一笔市场报价（原币种、分为单位，日元除外）换算成人民币。
  function quoteToCNY(quote) {
    if (!quote) return null;
    const rate = fxRates[quote.code];
    if (typeof rate !== 'number') return null;
    const major = quote.code === 'JPY' ? quote.units : quote.units / 100;
    return major * rate;
  }
  const cnyText = (v) => '¥' + v.toFixed(2);

  function cachedQuotes() {
    try {
      const all = JSON.parse(localStorage.getItem(cacheKey) || '{}');
      return new Map(Object.entries(all).filter(([, value]) =>
        value && Date.now() - value.time < priceTtl && Array.isArray(value.items)
      ));
    } catch {
      return new Map();
    }
  }

  function saveCache(cache) {
    try {
      const latest = [...cache].sort((a, b) => b[1].time - a[1].time).slice(0, 100);
      localStorage.setItem(cacheKey, JSON.stringify(Object.fromEntries(latest)));
    } catch {
      // 扫描和展示不依赖浏览器存储。
    }
  }

  function create(tag, attrs = {}, ...children) {
    const element = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
    element.append(...children);
    return element;
  }

  function communityUrl(value, base) {
    try {
      const url = new URL(value, base);
      return url.origin === origin ? url : null;
    } catch {
      return null;
    }
  }

  function detachedPage(html) {
    const template = document.createElement('template');
    template.innerHTML = html;
    return template.content;
  }

  async function readPage(url, controller) {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(18000)]);
    const response = await fetch(url, { signal, mode: 'same-origin', credentials: 'same-origin' });
    const finalUrl = communityUrl(response.url, origin);
    let reason = '';
    if (response.status === 429) reason = 'Steam 请求过于频繁，已停止本轮扫描。请稍后重试';
    if ([401, 403].includes(response.status) || finalUrl?.pathname.startsWith('/login')) {
      reason = 'Steam 拒绝访问或登录已过期。请检查登录和徽章隐私设置';
    }
    if (reason) {
      controller.abort(new Error(reason));
      throw controller.signal.reason;
    }
    if (!response.ok) throw new Error('Steam 返回 HTTP ' + response.status);
    if (!finalUrl) throw new Error('Steam 页面地址异常');
    return { doc: detachedPage(await response.text()), url: finalUrl };
  }

  function collectBadges(doc, base, records) {
    let unrecognized = 0;
    for (const row of doc.querySelectorAll('.badge_row')) {
      const link = row.querySelector('a[href*="/gamecards/"]');
      if (!link) continue;
      const url = communityUrl(link.getAttribute('href'), base);
      const match = url?.pathname.match(/^\/(?:id\/[^/]+|profiles\/\d+|my)\/gamecards\/(\d+)\/?$/);
      if (!match) continue;

      // 闪亮徽章：border=1，与普通版是两行，必须按 appid + 是否闪亮去重，
      // 否则闪亮版会被当成重复跳过。
      const foil = url.searchParams.get('border') === '1';
      const key = match[1] + ':' + Number(foil);
      if (records.has(key)) continue;
      const progress = clean(row.querySelector('.badge_progress_info, .badge_progress_info_bold')?.textContent);
      const text = clean(row.textContent);
      const counts = progress.match(/(\d+)\s*(?:\/|of)\s*(\d+)/i) ||
        text.match(/(?:已收集|已收集到|收集了)\s*(\d+)\s*(?:\/|张[，, ]*共)\s*(\d+)/u) ||
        text.match(/(\d+)\s*(?:\/|of)\s*(\d+)\s+cards collected/i);
      const ready = Boolean(row.querySelector('.badge_craft_button'));
      const totals = counts ? counts.slice(1).map(Number) : [];
      if (!ready && !(totals[1] > 0 && totals[0] <= totals[1])) {
        unrecognized++;
        continue;
      }

      const title = row.querySelector('.badge_title')?.cloneNode(true);
      title?.querySelectorAll('.badge_view_details').forEach((node) => node.remove());
      url.hash = '';
      url.searchParams.set('l', 'english');
      records.set(key, {
        appid: match[1], foil, url,
        name: clean(title?.textContent) || 'App ' + match[1],
        have: totals[0], total: totals[1], ready: ready || totals[0] === totals[1],
      });
    }
    return unrecognized;
  }

  function nextBadgePage(doc, base) {
    const page = Number(base.searchParams.get('p')) || 1;
    for (const link of doc.querySelectorAll('a.pagelink, a.pagebtn')) {
      const url = communityUrl(link.getAttribute('href'), base);
      if (url?.pathname.replace(/\/$/, '') !== ownerPath + '/badges') continue;
      if (Number(url.searchParams.get('p')) === page + 1) return url;
    }
    return null;
  }

  async function scanBadges(allPages, controller, status) {
    const records = new Map();
    const current = new URL(location.href);
    const first = new URL(current);
    first.searchParams.delete('p');
    let page = { doc: document, url: current };
    let pages = 0;
    let ignored = 0;
    let pageError = '';
    try {
      if (allPages && (Number(current.searchParams.get('p')) || 1) !== 1) {
        page = await readPage(first, controller);
      }
      while (page) {
        controller.signal.throwIfAborted();
        status.textContent = '正在整理徽章列表，已读取 ' + (++pages) + ' 页';
        if (!page.doc.querySelector('.badge_row') && page.doc !== document) {
          throw new Error('返回的页面没有徽章列表');
        }
        ignored += collectBadges(page.doc, page.url, records);
        const next = allPages ? nextBadgePage(page.doc, page.url) : null;
        if (!next) break;
        if (pages === maxPages) {
          pageError = '已达本轮 ' + maxPages + ' 页上限';
          break;
        }
        page = await readPage(next, controller);
      }
    } catch (error) {
      pageError = error.message || '后续页面读取失败';
    }
    return { badges: [...records.values()], pages, ignored, pageError };
  }

  function parseCards(doc) {
    const cards = [];
    for (const item of doc.querySelectorAll('.badge_card_set_card')) {
      const title = item.querySelector('.badge_card_set_title, .badge_card_set_text')?.cloneNode(true);
      const qty = clean(title?.querySelector('.badge_card_set_text_qty')?.textContent)
        .match(/^\((\d+)\)$/);
      title?.querySelectorAll('.badge_card_set_text_qty').forEach((node) => node.remove());
      const name = clean(title?.textContent);
      if (!name) throw new Error('某张卡片的名称无法读取');
      const unowned = item.classList.contains('unowned');
      const owned = item.classList.contains('owned');
      if (!qty && !unowned && !owned) throw new Error('无法读取卡片数量');
      cards.push({ name, owned: qty ? Number(qty[1]) > 0 : owned && !unowned });
    }
    if (!cards.length) throw new Error('Steam 未返回卡牌列表，可能没有访问权限');
    return cards;
  }

  // 市场搜索：按 appid 筛，不用游戏名模糊搜。
  // GPT 版只取第一页；这里加 start/count 翻页参数，由 fetchMarketListings 循环调用。
  function marketUrl(appid, start = 0, count = 10) {
    const url = new URL('/market/search', origin);
    url.search = new URLSearchParams({
      appid: '753', category_Game: 'app_' + appid,
      category_item_class: 'item_class_2', l: 'english',
      start: String(start), count: String(count),
    });
    return url;
  }

  function parseQuote(listing) {
    const format = currencies[listing.eCurrency];
    const raw = typeof listing.strMinSellSubtotal === 'string' ? listing.strMinSellSubtotal.trim() : '';
    if (!format || listing.cSellOrders <= 0 || (format.code === 'EUR' && !raw.includes('€'))) return null;
    const digits = raw.match(format.symbol)?.[1];
    if (!digits) return null;

    const decimal = !format.whole && /[.,]\d{2}$/.test(digits) ? digits.slice(-3, -2) : '';
    const grouped = decimal ? digits.slice(0, -3) : digits;
    if (!/^\d+$|^\d{1,3}(?:,\d{3})+$|^\d{1,3}(?:\.\d{3})+$/.test(grouped)) return null;
    if (decimal && grouped.includes(decimal)) return null;
    const units = Number(grouped.replace(/[,.]/g, '')) * (format.whole ? 1 : 100) +
      (decimal ? Number(digits.slice(-2)) : 0);
    return Number.isSafeInteger(units) && units > 0 ? { code: format.code, units } : null;
  }

  function getListings(doc, appid) {
    const raw = doc.querySelector('script#valve-ssr-data[type="application/json"]')?.textContent;
    if (!raw) throw new Error('Steam 市场没有返回报价数据');
    const snapshot = JSON.parse(raw);
    const stored = snapshot.renderContext?.queryData;
    const data = typeof stored === 'string' ? JSON.parse(stored) : stored;
    const query = data?.queries?.find((entry) =>
      entry.queryKey?.[0] === 'market_search' &&
      entry.queryKey?.[1]?.filters?.Game?.includes('app_' + appid) &&
      entry.queryKey?.[1]?.filters?.item_class?.includes('item_class_2')
    );
    const pages = query?.state?.data?.pages;
    if (!Array.isArray(pages)) throw new Error('未找到此游戏的市场报价列表');

    const items = [];
    for (const listing of pages.flatMap((page) => page.results || [])) {
      if (typeof listing?.strHash !== 'string' || !listing.strHash.startsWith(appid + '-')) continue;
      const type = clean(listing.asset_description?.type);
      if (!/\bTrading Card$/i.test(type)) continue;
      const foil = /\bFoil Trading Card$/i.test(type);
      const name = clean(listing.strHash.slice(appid.length + 1)
        .replace(/\s+\((?:Foil(?: Trading Card)?|Trading Card)\)$/i, ''));
      if (name) items.push({ name, foil, quote: parseQuote(listing), hash: listing.strHash });
    }
    return items;
  }

  // ══════════════ 市场翻页取价（合并版新增，GPT 版缺失） ══════════════
  // 按 start=0,10,20,… 翻页，直到某页不足 10 条、或已找齐这套卡、
  // 或某页没有新增条目为止。页与页之间延迟 700ms + 随机 600ms，
  // 429 按 5s × 尝试次数退避重试，最多 3 次；只有第一页失败才抛错，
  // 后续页失败则保留已拿到的数据，不丢掉整套徽章。
  async function fetchMarketListings(appid, expectedCount, foil, controller) {
    const all = new Map(); // hash -> item
    const pageSize = 10;
    const maxStart = 120;
    for (let start = 0; start < maxStart; start += pageSize) {
      controller.signal.throwIfAborted();
      if (start > 0) await sleep(700 + Math.random() * 600);
      let doc = null;
      let ok = false;
      let lastErr = null;
      for (let attempt = 0; attempt < 3 && !ok; attempt++) {
        try {
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(18000)]);
          const res = await fetch(marketUrl(appid, start, pageSize), { signal, mode: 'same-origin', credentials: 'same-origin' });
          if (res.status === 429) { await sleep(5000 * (attempt + 1)); continue; }
          if (!res.ok) { await sleep(1500); continue; }
          const finalUrl = communityUrl(res.url, origin);
          if ([401, 403].includes(res.status) || finalUrl?.pathname.startsWith('/login')) {
            throw new Error('Steam 拒绝访问或登录已过期。请检查登录和徽章隐私设置');
          }
          doc = detachedPage(await res.text());
          ok = true;
        } catch (e) {
          lastErr = e;
          if (controller.signal.aborted) throw e;
          if (e && /登录已过期/.test(e.message || '')) throw e;
          await sleep(1200);
        }
      }
      if (!ok) {
        if (start === 0) throw lastErr || new Error('Steam 市场读取失败');
        break;
      }
      let items;
      try {
        items = getListings(doc, appid);
      } catch (e) {
        if (start === 0) throw e;
        break;
      }
      let added = 0;
      for (const it of items) {
        if (!all.has(it.hash)) { all.set(it.hash, it); added++; }
      }
      if (items.length < pageSize) break; // 这页没满，后面没更多了
      if (added === 0) break; // 没有新增条目，避免原地打转
      if (expectedCount) {
        const relevantNames = new Set();
        for (const it of all.values()) if (it.foil === foil) relevantNames.add(it.name);
        if (relevantNames.size >= expectedCount) break; // 已找齐这套卡
      }
    }
    return [...all.values()];
  }

  function cardQuote(items, name, foil) {
    const exact = items.filter((item) => item.foil === foil && item.name === name);
    return exact.length === 1 ? exact[0] : null;
  }

  // ══════════════ 定价：精确价优先，缺价用同游戏同闪亮均价估算（带 *） ══════════════
  // 闪亮/普通必须匹配 foil 标记，绝不把闪亮卡按普通卡定价。
  function priceCard(items, name, foil) {
    const exact = cardQuote(items, name, foil);
    if (exact && exact.quote) {
      const c = quoteToCNY(exact.quote);
      if (typeof c === 'number') return { cny: c, estimated: false, item: exact };
    }
    const pool = [];
    for (const it of items) {
      if (it.foil !== foil || !it.quote) continue;
      const c = quoteToCNY(it.quote);
      if (typeof c === 'number') pool.push(c);
    }
    if (pool.length) {
      return { cny: pool.reduce((s, v) => s + v, 0) / pool.length, estimated: true, item: exact || null };
    }
    return { cny: null, estimated: true, item: exact || null };
  }

  // 已有散卡如果直接卖掉能得多少（扣 15% 手续费）。
  // 优先用已有卡的精确价求均值；没有精确价时用缺卡均价或同游戏均价兜底。
  function ownedSellValue(cards, items, foil, buyTotal, knownCount) {
    const owned = cards.filter((c) => c.owned);
    if (!owned.length) return 0;
    const exactCNY = [];
    for (const c of owned) {
      const p = priceCard(items, c.name, foil);
      if (!p.estimated && typeof p.cny === 'number') exactCNY.push(p.cny);
    }
    let avg = 0;
    if (exactCNY.length) {
      avg = exactCNY.reduce((s, v) => s + v, 0) / exactCNY.length;
    } else if (typeof buyTotal === 'number' && knownCount > 0) {
      avg = buyTotal / knownCount;
    } else {
      const pool = [];
      for (const it of items) {
        if (it.foil !== foil || !it.quote) continue;
        const cc = quoteToCNY(it.quote);
        if (typeof cc === 'number') pool.push(cc);
      }
      avg = pool.length ? pool.reduce((s, v) => s + v, 0) / pool.length : 0;
    }
    return owned.length * avg * (1 - FEE);
  }

  function link(url, label, className = '') {
    return create('a', { href: url, class: className, target: '_blank', rel: 'noopener noreferrer' }, label);
  }

  // 缺卡明细行：精确价显示「卡名 ¥0.22 ($0.03)」，人民币在前，原币种在括号里；
  // 估算价显示「卡名 ¥0.22*」，不链到具体商品，避免误导；无价显示未查到报价。
  function cardDetailLine(card) {
    if (card.listing && card.listing.quote && typeof card.cny === 'number' && !card.estimated) {
      const url = origin + '/market/listings/753/' + encodeURIComponent(card.listing.hash);
      return link(url, card.name + ' ' + cnyText(card.cny) + ' (' + money(card.listing.quote) + ')');
    }
    if (typeof card.cny === 'number') {
      return create('span', {}, card.name + ' ' + cnyText(card.cny) + '*');
    }
    if (card.listing) {
      const url = origin + '/market/listings/753/' + encodeURIComponent(card.listing.hash);
      return link(url, card.name + ' · 无有效报价 (No valid price)');
    }
    return create('span', {}, card.name + ' · 未查到报价 (No quote)');
  }

  function rowFor(badge, result) {
    const title = link(badge.url, badge.name + (badge.foil ? '（闪亮）' : ''));
    const checklist = create('td', { class: 'cards' });
    const have = result?.have ?? badge.have;
    const total = result?.total ?? badge.total;
    const need = Number.isInteger(total) && Number.isInteger(have) ? total - have : null;
    const isReady = badge.ready || need === 0;
    let advice = '待检查 (Pending)';
    let adviceCls = '';
    let buyText = '—';
    let dropText = '—';
    let netText = '—';
    let netCls = '';
    let costForSort = Infinity;

    if (result?.error && !result?.pricedMissing) {
      // 详情页失败：不要生成假的“值得合 ¥0.00”，只显示错误。
      advice = '读取失败 (Failed)';
      adviceCls = 'warn';
      checklist.append(create('div', { class: 'warn' }, result.error));
    } else if (isReady) {
      advice = '可合成 (Ready)';
      adviceCls = 'pos';
      buyText = '¥0.00';
      dropText = cnyText(DROP_NET);
      netText = '+' + cnyText(DROP_NET);
      netCls = 'pos';
      costForSort = -1;
      checklist.append(create('div', {}, '已集齐，直接合成 (Complete, ready to craft)'));
    } else if (result?.pricedMissing) {
      const cards = result.pricedMissing;
      if (typeof result.buyTotal === 'number') {
        buyText = cnyText(result.buyTotal) + (result.buyComplete ? '' : ' *');
        dropText = cnyText(DROP_NET);
        costForSort = result.buyTotal;
        if (typeof result.netVsSell === 'number') {
          netText = (result.netVsSell >= 0 ? '+' : '') + cnyText(result.netVsSell);
          netCls = result.netVsSell >= 0 ? 'pos' : 'neg';
        }
        if (result.worthCraft) { advice = '值得合 (Craft)'; adviceCls = 'pos'; }
        else { advice = '卖散卡 (Sell)'; adviceCls = 'neg'; }
      } else {
        advice = '待核价 (To price)';
        adviceCls = 'warn';
        buyText = '待核价';
        dropText = cnyText(DROP_NET);
      }
      for (const card of cards) {
        checklist.append(create('div', {}, cardDetailLine(card)));
      }
      if (result.error) {
        checklist.append(create('div', { class: 'warn' }, result.error));
      }
    }
    if (need !== null && need > 0 && result) {
      checklist.append(link(marketUrl(badge.appid), '到市场核对 (Check market)', 'market'));
    }
    if (result?.changed) {
      checklist.append(create('div', { class: 'warn' }, '进度以详情页为准 (Progress per detail page)'));
    }
    // pending 行绝不加 done（dimmed）类，只有已集齐的行才加。
    const cls = (badge.foil ? 'foil' : '') + (isReady ? ' done' : '');
    const tr = create('tr', { class: cls.trim() });
    tr.dataset.cost = String(costForSort);
    tr.append(
      create('td', {}, title),
      create('td', { class: 'num' }, total ? have + '/' + total : '—'),
      create('td', { class: 'num' }, need === null ? '—' : String(need)),
      create('td', { class: adviceCls }, advice),
      create('td', { class: 'num' }, buyText),
      create('td', { class: 'num' }, dropText),
      create('td', { class: 'num ' + netCls }, netText),
      checklist,
    );
    return tr;
  }

  async function inspect(badge, controller, quotesFor) {
    let result = {};
    try {
      const page = await readPage(badge.url, controller);
      if (page.url.pathname.replace(/\/$/, '') !== badge.url.pathname.replace(/\/$/, '') ||
          (page.url.searchParams.get('border') === '1') !== badge.foil) {
        throw new Error('详情页跳转了，无法确认卡组');
      }
      const cards = parseCards(page.doc);
      const have = cards.filter((card) => card.owned).length;
      const missing = cards.filter((card) => !card.owned);
      result = { have, total: cards.length, missing, changed: have !== badge.have || cards.length !== badge.total, cards };
      if (missing.length) {
        const items = await quotesFor(badge.appid, cards.length, badge.foil);
        result.items = items;
        result.pricedMissing = missing.map((card) => {
          const p = priceCard(items, card.name, badge.foil);
          return { ...card, listing: p.item, cny: p.cny, estimated: p.estimated };
        });
        const known = result.pricedMissing.filter((c) => typeof c.cny === 'number');
        result.buyTotal = known.length ? known.reduce((s, c) => s + c.cny, 0) : null;
        result.buyComplete = known.length === missing.length;
        result.sellOwned = ownedSellValue(cards, items, badge.foil, result.buyTotal, known.length);
        if (typeof result.buyTotal === 'number') {
          // 合成经济：合成到手 - 买卡，要大于直接卖散卡，才值得合。
          result.craftCash = DROP_NET - result.buyTotal;
          result.worthCraft = result.craftCash > result.sellOwned;
          result.bestProfit = result.worthCraft ? result.craftCash : result.sellOwned;
          result.netVsSell = result.craftCash - result.sellOwned;
        } else {
          result.craftCash = null;
          result.worthCraft = false;
          result.bestProfit = 0;
          result.netVsSell = null;
        }
      } else {
        result.pricedMissing = [];
        result.buyTotal = 0;
        result.buyComplete = true;
        result.sellOwned = 0;
        result.craftCash = DROP_NET;
        result.worthCraft = true;
        result.bestProfit = DROP_NET;
        result.netVsSell = DROP_NET;
      }
    } catch (error) {
      if (controller.signal.aborted) return null;
      result.error = error.name === 'TimeoutError' ? 'Steam 响应超时' : error.message || '请求失败';
    }
    return result;
  }

  function keepPanelPosition(panel, bar) {
    const clamp = (value, limit) => Math.max(0, Math.min(value, limit));
    const fit = (left, top) => {
      const size = panel.getBoundingClientRect();
      panel.style.left = clamp(left, window.innerWidth - size.width) + 'px';
      panel.style.top = clamp(top, window.innerHeight - size.height) + 'px';
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
    };
    function fitCurrent() {
      if (panel.hidden || !panel.style.left) return;
      fit(parseFloat(panel.style.left), parseFloat(panel.style.top));
    }
    try {
      const saved = JSON.parse(localStorage.getItem(panelKey) || 'null');
      if (saved?.width > 0 && saved.height > 0) {
        panel.style.width = saved.width + 'px';
        panel.style.height = saved.height + 'px';
      }
      if (Number.isFinite(saved?.left) && Number.isFinite(saved?.top)) {
        panel.style.left = saved.left + 'px';
        panel.style.top = saved.top + 'px';
        panel.style.right = 'auto';
        panel.style.bottom = 'auto';
      }
    } catch {
      // 使用默认布局。
    }

    let drag;
    bar.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !event.isPrimary || event.target.closest('button')) return;
      const rect = panel.getBoundingClientRect();
      drag = { id: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top };
      bar.setPointerCapture(event.pointerId);
    });
    bar.addEventListener('pointermove', (event) => {
      if (drag?.id === event.pointerId) fit(event.clientX - drag.x, event.clientY - drag.y);
    });
    function save() {
      if (panel.hidden) return;
      const position = panel.getBoundingClientRect();
      try {
        localStorage.setItem(panelKey, JSON.stringify({
          left: panel.style.left ? position.left : null,
          top: panel.style.top ? position.top : null,
          width: position.width, height: position.height,
        }));
      } catch {
        // 浏览器禁用存储时仍可调整面板。
      }
    }
    function stopDrag(event) {
      if (drag?.id !== event.pointerId) return;
      drag = null;
      save();
    }
    bar.addEventListener('pointerup', stopDrag);
    bar.addEventListener('pointercancel', stopDrag);
    bar.addEventListener('lostpointercapture', stopDrag);
    window.addEventListener('resize', fitCurrent);
    new ResizeObserver(() => {
      fitCurrent();
      save();
    }).observe(panel);
    return fitCurrent;
  }

  function mount() {
    const host = create('div', { id: 'steam-card-helper-v2' });
    const shadow = host.attachShadow({ mode: 'open' });
    const style = create('style', {}, `
      :host { all: initial; }
      * { box-sizing: border-box; }
      button, a, input { font: inherit; }
      button { border: 1px solid #58776b; border-radius: 6px; background: #25453b; color: #eff9f4; padding: 5px 10px; cursor: pointer; }
      button:hover { background: #365c50; }
      button:disabled { opacity: .55; cursor: default; }
      :focus-visible { outline: 2px solid #8bd8b8; outline-offset: 2px; }
      .panel, .show { position: fixed; right: 12px; bottom: 12px; z-index: 2147483647; }
      .panel { display: flex; flex-direction: column; width: min(820px, calc(100vw - 24px)); height: min(560px, calc(100vh - 24px)); max-width: calc(100vw - 12px); max-height: calc(100vh - 12px); min-width: min(280px, calc(100vw - 12px)); min-height: min(220px, calc(100vh - 12px)); resize: both; color: #e8f0ec; background: #151e1a; border: 1px solid #52675e; border-radius: 12px; overflow: hidden; box-shadow: 0 10px 35px #0008; font: 13px/1.45 "Segoe UI", system-ui, sans-serif; }
      .show { font: 600 13px/1.45 "Segoe UI", system-ui, sans-serif; }
      [hidden] { display: none !important; }
      header, .options, .status, .summary, footer { padding: 8px 12px; border-bottom: 1px solid #33473e; }
      header { display: flex; gap: 6px; align-items: center; background: #21332b; cursor: move; touch-action: none; user-select: none; }
      strong { flex: 1; font-size: 14px; }
      .options { display: flex; flex-wrap: wrap; gap: 6px 12px; color: #c3d6cd; }
      label { display: inline-flex; align-items: center; gap: 4px; }
      .status, .summary, footer { color: #b6cec2; }
      .scroll { flex: 1; overflow: auto; min-height: 0; }
      table { width: 100%; min-width: 720px; border-collapse: collapse; }
      td, th { border-bottom: 1px solid #2d4037; padding: 6px 9px; text-align: left; vertical-align: top; }
      th { position: sticky; top: 0; background: #24362e; white-space: nowrap; }
      .num { font-variant-numeric: tabular-nums; white-space: nowrap; }
      .pos { color: #6fcf97; }
      .neg { color: #e0776a; }
      a { color: #9fdfc3; text-decoration: underline; text-underline-offset: 2px; }
      .foil td:first-child a { color: #f2cb7d; }
      tr.done { opacity: .5; }
      .cards { min-width: 155px; overflow-wrap: anywhere; font-size: 12px; }
      .market { display: inline-block; margin-top: 3px; }
      .warn { color: #efc58a; }
      footer { font-size: 12px; border: 0; border-top: 1px solid #33473e; }
      @media (max-width: 390px) { header { padding-inline: 8px; } header button { padding-inline: 6px; } }
    `);
    const show = create('button', { type: 'button', class: 'show' }, 'Steam 补卡助手');
    const start = create('button', { type: 'button' }, '扫描 (Scan)');
    const hide = create('button', { type: 'button' }, '收起 (Hide)');
    const allPages = create('input', { type: 'checkbox' });
    const fresh = create('input', { type: 'checkbox' });
    const status = create('div', { class: 'status', role: 'status' }, '点击「扫描」读取此页的卡牌徽章。(Click Scan to read badges on this page.)');
    const summary = create('div', { class: 'summary' }, '尚未扫描 (Not scanned yet)');
    const body = create('tbody');
    const headings = ['游戏', '已收集', '缺卡', '建议', '买卡', '掉落物', '盈亏', '缺卡明细'];
    const table = create('table', {}, create('thead', {}, create('tr', {},
      ...headings.map((heading) => create('th', { scope: 'col' }, heading))
    )), body);
    const bar = create('header', {}, create('strong', {}, 'Steam 补卡助手 (Steam Card Helper)'), start, hide);
    const panel = create('section', { class: 'panel', 'aria-label': 'Steam 补卡助手', hidden: '' },
      bar,
      create('div', { class: 'options' },
        create('label', {}, allPages, '从第 1 页扫描全部徽章 (Scan all pages)'),
        create('label', {}, fresh, '重新取价 (Refresh prices)'),
      ),
      status, summary,
      create('div', { class: 'scroll', tabindex: '0', 'aria-label': '缺卡和市场报价' }, table),
      create('footer', {}, '报价为 Steam 当前在售最低参考价，已换算人民币，缓存最多 20 分钟。掉落物按到手价 ¥0.51 算（已扣 15% 手续费）。* = 同游戏均价估算。Prices are Steam\'s lowest listings, converted to CNY, cached up to 20 min. Drop value is net ¥0.51 after 15% fee. * = average estimate.')
    );
    shadow.append(style, show, panel);
    document.body.append(host);
    const fitPanel = keepPanelPosition(panel, bar);

    show.addEventListener('click', () => {
      panel.hidden = false;
      show.hidden = true;
      fitPanel();
      start.focus();
    });
    hide.addEventListener('click', () => {
      panel.hidden = true;
      show.hidden = false;
      show.focus();
    });

    let controller;
    start.addEventListener('click', async () => {
      if (controller) {
        controller.abort(new Error('已停止扫描'));
        status.textContent = '正在停止扫描…';
        return;
      }

      controller = new AbortController();
      start.textContent = '停止 (Stop)';
      allPages.disabled = true;
      fresh.disabled = true;
      body.replaceChildren();
      summary.textContent = '正在扫描 (Scanning)…';
      const cache = cachedQuotes();
      const inflight = new Map();
      const useCache = !fresh.checked;
      async function quotesFor(appid, expectedCount, foil) {
        if (useCache && cache.has(appid)) return cache.get(appid).items;
        if (!inflight.has(appid)) {
          const task = fetchMarketListings(appid, expectedCount, foil, controller).then((items) => {
            if (items.some((item) => item.quote)) cache.set(appid, { time: Date.now(), items });
            return items;
          });
          inflight.set(appid, task);
        }
        return inflight.get(appid);
      }

      try {
        // 汇率必须先 await 回来再扫，否则第一遍用的是备用汇率，价格全偏。
        await loadFx();
        status.textContent = '汇率 USD→CNY ' + fxRates.USD.toFixed(2) + (fxLive ? '（实时）' : '（备用）') + '，正在扫描…';
        const scan = await scanBadges(allPages.checked, controller, status);
        const pending = scan.badges.filter((badge) => !badge.ready);
        const results = new Map();
        const rows = new Map();
        for (const badge of scan.badges) {
          const row = rowFor(badge);
          rows.set(badge, row);
          body.append(row);
        }

        let cursor = 0;
        let finished = 0;
        async function worker() {
          while (!controller.signal.aborted && cursor < pending.length) {
            const badge = pending[cursor++];
            const result = await inspect(badge, controller, quotesFor);
            if (!result) return;
            results.set(badge, result);
            rows.get(badge).replaceWith(rowFor(badge, result));
            status.textContent = '已检查 ' + (++finished) + '/' + pending.length + ' 套待补卡徽章';
          }
        }
        await Promise.all([worker(), worker()]);

        const sorted = [...scan.badges].sort((a, b) => {
          const ra = results.get(a);
          const rb = results.get(b);
          const aReady = a.ready || ra?.missing?.length === 0;
          const bReady = b.ready || rb?.missing?.length === 0;
          if (aReady !== bReady) return Number(bReady) - Number(aReady);
          const aCost = typeof ra?.buyTotal === 'number' ? ra.buyTotal : Infinity;
          const bCost = typeof rb?.buyTotal === 'number' ? rb.buyTotal : Infinity;
          if (aCost !== bCost) return aCost - bCost;
          return a.name.localeCompare(b.name, 'zh-CN');
        });
        body.replaceChildren(...sorted.map((badge) => rowFor(badge, results.get(badge))));
        saveCache(cache);

        const nowReady = scan.badges.filter((badge) => badge.ready || results.get(badge)?.missing?.length === 0).length;
        const missingCount = pending.reduce((sum, badge) =>
          sum + (results.get(badge)?.missing?.length ?? (badge.total - badge.have)), 0);
        const craftCount = [...results.values()].filter((r) => r.worthCraft).length;
        const totalBest = [...results.values()].reduce((s, r) =>
          s + (typeof r.bestProfit === 'number' ? r.bestProfit : 0), 0);
        const pricedCount = [...results.values()].filter((r) => typeof r.buyTotal === 'number').length;
        summary.textContent = '已识别 ' + scan.badges.length + ' 套 (Badges) · 已齐 ' + nowReady +
          ' 套 (Ready) · 缺 ' + missingCount + ' 张 (Missing) · 值得合 ' + craftCount +
          ' 个 (Craft) · 按建议操作总收益 ' + cnyText(totalBest) + ' (Total best profit)' +
          ' · 可完整核价 ' + pricedCount + ' 套';
        const resultText = scan.badges.length
          ? '已扫描 ' + scan.pages + ' 页，检查 ' + finished + '/' + pending.length + ' 套待补卡徽章'
          : '这次没有识别到可统计的卡组，请确认页面展示了收集进度';
        status.textContent = [resultText, scan.ignored ? scan.ignored + ' 个条目未显示可识别进度' : '',
          scan.pageError, controller.signal.aborted ? controller.signal.reason?.message : '']
          .filter((part, index, list) => part && list.indexOf(part) === index).join(' · ');
      } catch (error) {
        status.textContent = '扫描中断：' + (error.message || '未知错误');
      } finally {
        controller = null;
        allPages.disabled = false;
        fresh.disabled = false;
        start.textContent = '重新扫描 (Rescan)';
      }
    });
  }

  mount();
})();
