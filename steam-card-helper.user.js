// ==UserScript==
// @name         Steam 补卡助手 - Steam Card Helper
// @namespace    https://github.com/yuguanghang516/steam-card-helper
// @version      2.4.4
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
  const priceTtl = 60 * 60 * 1000; // 市场价缓存 60 分钟
  const cacheKey = 'steam-card-helper:market:v2';
  const panelKey = 'steam-card-helper:panel:v2';
  const fxCacheKey = 'steam-card-helper:fx:v2';
  const detailCacheKey = 'steam-card-helper:detail:v2';
  const detailTtl = 10 * 60 * 1000; // 详情页缓存 10 分钟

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

  // 汇率预取：扫描开始时并行加载，不阻塞徽章列表；第一次需要换算时再 await。
  let fxReadyPromise = null;
  function ensureFx() {
    if (!fxReadyPromise) fxReadyPromise = loadFx();
    return fxReadyPromise;
  }

  // 详情页缓存：10 分钟内重扫不再抓详情页。
  function getDetailCache(appid, foil) {
    try {
      const all = JSON.parse(localStorage.getItem(detailCacheKey) || '{}');
      const v = all[appid + ':' + Number(foil)];
      return v && Date.now() - v.t < detailTtl && Array.isArray(v.cards) ? v.cards : null;
    } catch { return null; }
  }
  function setDetailCache(appid, foil, cards) {
    try {
      const all = JSON.parse(localStorage.getItem(detailCacheKey) || '{}');
      all[appid + ':' + Number(foil)] = { t: Date.now(), cards };
      const keys = Object.keys(all);
      if (keys.length > 200) {
        keys.sort((a, b) => all[a].t - all[b].t).slice(0, keys.length - 200).forEach((k) => delete all[k]);
      }
      localStorage.setItem(detailCacheKey, JSON.stringify(all));
    } catch {}
  }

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
      // 徽章等级：已合成过的徽章行内有 "Level N, 100 XP"（中文界面 "等级 N, 100 经验"），
      // N 就是合成次数（1–5，满级 5）；没合成过的只有收集进度，没有这行，等级为 0。
      // 必须带 XP/经验锚点：徽章名本身可能含 "Level 1"（如 "Summer Sale 2017 Lvl 1"），
      // 不带锚点会误判。普通/闪亮各行单独解析，互不干扰；解析不到就按 0 处理，绝不编等级。
      const levelMatch = text.match(/\bLevel\s+(\d+)\s*,\s*\d+\s*XP/i) ||
        text.match(/等级\s*(\d+)\s*[，,]\s*\d+\s*经验/);
      let level = levelMatch ? Number(levelMatch[1]) : 0;
      if (!Number.isInteger(level) || level < 0 || level > 5) level = 0;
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
        appid: match[1], foil, url, level,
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
  // 或某页没有新增条目为止。页与页之间延迟 250ms + 随机 250ms，
  // 429 按 5s × 尝试次数退避重试，最多 3 次；只有第一页失败才抛错，
  // 后续页失败则保留已拿到的数据，不丢掉整套徽章。
  async function fetchMarketListings(appid, expectedCount, foil, controller) {
    const all = new Map(); // hash -> item
    const pageSize = 10;
    const maxStart = 120;
    for (let start = 0; start < maxStart; start += pageSize) {
      controller.signal.throwIfAborted();
      if (start > 0) await sleep(250 + Math.random() * 250);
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

  // 缺卡明细芯片：每一张缺卡都是一个直达市场购买页的链接，点击打开就能买。
  // 市场地址格式 https://steamcommunity.com/market/listings/753/{hash}，
  // hash 就是市场数据里的 strHash（如 298630-Bald Eagle，闪亮卡是 298630-(Foil) Bald Eagle）。
  // 有精确 hash 就直接用它；估算价（*）或无价时没有精确 hash，就用 appid + 英文卡名
  // （闪亮加 "(Foil) " 前缀）现拼，保证每张卡都能点开。链接 href 里永远是完整卡名，
  // 芯片上显示截断了也不影响；title 里放完整卡名。
  // 显示保持不变：精确价「卡名 ¥0.22 ($0.03)」（人民币在前，原币种在括号里；
  // 原币种本身就是人民币时不重复写「(CNY 0.41)」），估算价「卡名 ¥0.22*」，
  // 无有效报价 / 未查到报价也照样给链接，点开可以自己去市场看。
  function marketListingUrl(appid, name, foil, hash) {
    if (hash) return origin + '/market/listings/753/' + encodeURIComponent(hash);
    // 卡名本身可能已经带了 (Foil) 前缀或后缀，先去掉再按 foil 标记统一拼，避免重复。
    const base = clean(name).replace(/^\(Foil\)\s*/i, '').replace(/\s*\(Foil\)$/i, '');
    return origin + '/market/listings/753/' +
      encodeURIComponent(appid + '-' + (foil ? '(Foil) ' : '') + base);
  }

  function cardDetailLine(card, badge) {
    const url = marketListingUrl(badge.appid, card.name, badge.foil, card.listing?.hash);
    let label;
    if (card.listing && card.listing.quote && typeof card.cny === 'number' && !card.estimated) {
      label = card.listing.quote.code === 'CNY'
        ? card.name + ' ' + cnyText(card.cny)
        : card.name + ' ' + cnyText(card.cny) + ' (' + money(card.listing.quote) + ')';
    } else if (typeof card.cny === 'number') {
      label = card.name + ' ' + cnyText(card.cny) + '*';
    } else if (card.listing) {
      label = card.name + ' · 无有效报价 (No valid price)';
    } else {
      label = card.name + ' · 未查到报价 (No quote)';
    }
    // 芯片本身就是链接：整个芯片都能点开购买，title 放完整卡名。
    const el = link(url, label, 'chip');
    el.setAttribute('title', card.name + ' — 点击打开市场购买 (Click to buy on Market)');
    return el;
  }

  function rowFor(badge, result) {
    const title = link(badge.url, badge.name);
    title.setAttribute('title', badge.name);
    const gameCell = create('div', { class: 'game-cell' }, title);
    if (badge.foil) gameCell.append(create('span', { class: 'foil-tag' }, '闪亮 FOIL'));
    const checklist = create('td', { class: 'cards' });
    const have = result?.have ?? badge.have;
    const total = result?.total ?? badge.total;
    const need = Number.isInteger(total) && Number.isInteger(have) ? total - have : null;
    const isReady = badge.ready || need === 0;
    // 等级：0 = 从没合成过，1–4 = 合成过该次数，5 = 已满级，无法再次合成。
    const level = badge.level ?? 0;
    const isMaxed = level >= 5;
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
      if (isMaxed) {
        // Lv.5 已满级：无法再次合成，只标注，不推荐任何操作。
        advice = '已满级 (Max)';
        adviceCls = 'max';
        buyText = '¥0.00';
        dropText = '—';
        netText = '—';
        costForSort = -1;
        checklist.append(create('div', {}, '已满级 Lv.5，无法再次合成 (Max level, cannot craft again)'));
      } else {
        advice = '可合成 (Ready)';
        adviceCls = 'pos';
        buyText = '¥0.00';
        dropText = cnyText(DROP_NET);
        netText = '+' + cnyText(DROP_NET);
        netCls = 'pos';
        costForSort = -1;
        checklist.append(create('div', {}, '已集齐，直接合成 (Complete, ready to craft)'));
      }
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
        if (isMaxed) {
          // Lv.5 已满级：合成已无收益，只能卖散卡；掉落和合成盈亏不适用。
          // 盈亏列改显示已有散卡能卖多少钱（即推荐操作的收益）。
          advice = '已满级 (Max)';
          adviceCls = 'max';
          dropText = '—';
          if (typeof result.sellOwned === 'number' && result.sellOwned > 0) {
            netText = '+' + cnyText(result.sellOwned);
            netCls = 'pos';
          } else {
            netText = '—';
          }
        } else if (result.worthCraft) { advice = '值得合 (Craft)'; adviceCls = 'pos'; }
        else { advice = '卖散卡 (Sell)'; adviceCls = 'neg'; }
      } else {
        advice = '待核价 (To price)';
        adviceCls = 'warn';
        buyText = '待核价';
        dropText = cnyText(DROP_NET);
      }
      // 明细芯片横向排列、单行不换行；每个芯片本身就是直达市场购买页的链接
      // （估算价 * 和未查到报价的也一样能点开）；超过 6 张只显示前 6 个，剩下的收进
      // “+还有 N 张”里点开展示，行高封顶 96px + 内部深色滚动条。
      const details = create('div', { class: 'details' });
      for (const card of cards.slice(0, 6)) {
        details.append(cardDetailLine(card, badge));
      }
      if (cards.length > 6) {
        const more = create('button', { type: 'button', class: 'chip more' },
          '+还有 ' + (cards.length - 6) + ' 张 (Show more)');
        more.addEventListener('click', () => {
          for (const card of cards.slice(6)) {
            details.append(cardDetailLine(card, badge));
          }
          more.remove();
        });
        details.append(more);
      }
      checklist.append(details);
      if (result.error) {
        checklist.append(create('div', { class: 'warn' }, result.error));
      }
    }
    // “到市场核对”每行只渲染一次，放在明细格底部（block 独占一行）。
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
    const pillCls = advice.startsWith('值得合') ? 'pill pill-craft'
      : advice.startsWith('卖散卡') ? 'pill pill-sell'
      : advice.startsWith('可合成') ? 'pill pill-ready'
      : advice.startsWith('已满级') ? 'pill pill-max' : 'pill pill-warn';
    // pill 分两段渲染：中文一段、英文括号一段，窄了就上下两行，绝不裁剪。
    const adviceMatch = advice.match(/^(.+?)\s*(\([^)]*\))$/);
    const pillChildren = adviceMatch
      ? [create('span', {}, adviceMatch[1]), create('span', { class: 'pill-en' }, adviceMatch[2])]
      : [advice];
    let xpText = '—';
    if (isMaxed) xpText = '—'; // Lv.5 已满级：合成不再给经验
    else if (isReady) xpText = '¥0.00 /100XP';
    else if (result?.xpCost != null && typeof result.xpCost === 'number') xpText = cnyText(result.xpCost) + ' /100XP';
    // 等级格：Lv.0 未合成（灰）、Lv.1–4 已合 N 次（蓝）、Lv.5 已满级（金）。
    const lvlCls = level >= 5 ? 'lvl lvl-max' : level > 0 ? 'lvl lvl-done' : 'lvl lvl-none';
    const lvlSub = level >= 5 ? '已满级' : level > 0 ? '已合' + level + '次' : '未合成';
    const levelCell = create('td', { class: 'level' }, create('span', { class: lvlCls },
      create('span', { class: 'lvl-top' }, 'Lv.' + level),
      create('span', { class: 'lvl-sub' }, lvlSub)));
    tr.append(
      create('td', { class: 'game' }, gameCell),
      levelCell,
      create('td', { class: 'num' }, total ? have + '/' + total : '—'),
      create('td', { class: 'num' }, need === null ? '—' : String(need)),
      create('td', { class: 'advice' }, create('span', { class: pillCls }, ...pillChildren)),
      create('td', { class: 'num' }, buyText),
      create('td', { class: 'num' }, dropText),
      create('td', { class: 'num ' + netCls }, netText),
      create('td', { class: 'num xp' }, xpText),
      checklist,
    );
    return tr;
  }

  async function inspect(badge, controller, quotesFor) {
    let result = {};
    // Lv.5 已满级：无法再次合成，不给经验；最佳操作是卖散卡。
    const isMaxedBadge = (badge.level ?? 0) >= 5;
    try {
      const cachedCards = getDetailCache(badge.appid, badge.foil);
      let cards;
      if (cachedCards && (!badge.total || cachedCards.length === badge.total)) {
        cards = cachedCards;
      } else {
        const page = await readPage(badge.url, controller);
        if (page.url.pathname.replace(/\/$/, '') !== badge.url.pathname.replace(/\/$/, '') ||
            (page.url.searchParams.get('border') === '1') !== badge.foil) {
          throw new Error('详情页跳转了，无法确认卡组');
        }
        cards = parseCards(page.doc);
        setDetailCache(badge.appid, badge.foil, cards);
      }
      // 汇率在扫描开始时已并行预取；这里第一次需要换算时等它回来，不阻塞徽章列表。
      await ensureFx();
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
          result.worthCraft = !isMaxedBadge && result.craftCash > result.sellOwned;
          result.bestProfit = isMaxedBadge ? result.sellOwned
            : result.worthCraft ? result.craftCash : result.sellOwned;
          result.netVsSell = result.craftCash - result.sellOwned;
          // 经验成本：攒 100XP 的净花费 = 买卡 + 放弃的散卡卖价 - 合成掉落到手。
          // Lv.5 已满级不再给经验，经验成本无意义，置 null 让它在攒经验排序里排最后。
          result.xpCost = isMaxedBadge ? null : result.buyTotal + result.sellOwned - DROP_NET;
        } else {
          result.craftCash = null;
          result.worthCraft = false;
          result.bestProfit = isMaxedBadge ? result.sellOwned : 0;
          result.netVsSell = null;
          result.xpCost = null;
        }
      } else {
        result.pricedMissing = [];
        result.buyTotal = 0;
        result.buyComplete = true;
        result.sellOwned = 0;
        result.craftCash = DROP_NET;
        result.worthCraft = !isMaxedBadge;
        result.bestProfit = isMaxedBadge ? 0 : DROP_NET;
        result.netVsSell = isMaxedBadge ? null : DROP_NET;
        result.xpCost = isMaxedBadge ? null : 0;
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
      :host { all: initial; color-scheme: dark; background: #171d29; }
      * { box-sizing: border-box; scrollbar-width: thin; scrollbar-color: #3a5a7a #1b2838; }
      /* 滚动条：Shadow DOM 里必须显式指定深色，否则浏览器按浅色主题画白条。
         color-scheme: dark 是根治手段（默认滚动条也变深），下面再把每个可滚动
         容器（面板 / 表格区 / 明细区）的 webkit 滚动条逐一刷成深蓝灰。 */
      ::-webkit-scrollbar { width: 10px; height: 10px; }
      ::-webkit-scrollbar-track { background: #1b2838; }
      ::-webkit-scrollbar-thumb { background: #3a5a7a; border-radius: 5px; border: 2px solid #1b2838; }
      ::-webkit-scrollbar-thumb:hover { background: #66c0f4; }
      ::-webkit-scrollbar-corner { background: #1b2838; }
      .panel, .scroll, .details { scrollbar-width: thin; scrollbar-color: #3a5a7a #1b2838; color-scheme: dark; }
      .panel::-webkit-scrollbar, .scroll::-webkit-scrollbar, .details::-webkit-scrollbar { width: 10px; height: 10px; }
      .panel::-webkit-scrollbar-track, .scroll::-webkit-scrollbar-track, .details::-webkit-scrollbar-track { background: #1b2838; }
      .panel::-webkit-scrollbar-thumb, .scroll::-webkit-scrollbar-thumb, .details::-webkit-scrollbar-thumb { background: #3a5a7a; border-radius: 5px; border: 2px solid #1b2838; }
      .panel::-webkit-scrollbar-thumb:hover, .scroll::-webkit-scrollbar-thumb:hover, .details::-webkit-scrollbar-thumb:hover { background: #66c0f4; }
      .panel::-webkit-scrollbar-corner, .scroll::-webkit-scrollbar-corner, .details::-webkit-scrollbar-corner { background: #1b2838; }
      button, a, input, select { font: inherit; }
      button { border: 1px solid #3d5a73; border-radius: 8px; background: #2a475e; color: #d6e2ec; padding: 6px 12px; cursor: pointer; }
      button:hover { background: #3d5a73; }
      button:disabled { opacity: .55; cursor: default; }
      button.go { background: #66c0f4; border-color: #66c0f4; color: #0f1922; font-weight: 700; }
      button.go:hover { background: #8fd0f5; }
      :focus-visible { outline: 2px solid #66c0f4; outline-offset: 2px; }
      .panel, .show { position: fixed; right: 12px; bottom: 12px; z-index: 2147483647; }
      .panel { display: flex; flex-direction: column; width: min(980px, 96vw); height: min(620px, calc(100vh - 24px)); max-width: calc(100vw - 12px); max-height: calc(100vh - 12px); min-width: min(320px, calc(100vw - 12px)); min-height: min(240px, calc(100vh - 12px)); resize: both; color: #d6e2ec; background: #171d29; border: 1px solid #2a475e; border-radius: 14px; overflow: hidden; box-shadow: 0 14px 44px #000a; font: 13.5px/1.5 "Segoe UI", system-ui, sans-serif; }
      .show { font: 700 13px/1.5 "Segoe UI", system-ui, sans-serif; background: #66c0f4; color: #0f1922; border: 0; border-radius: 999px; padding: 10px 18px; box-shadow: 0 6px 20px #0008; }
      .show:hover { background: #8fd0f5; }
      [hidden] { display: none !important; }
      header { display: flex; gap: 8px; align-items: center; background: #1b2838; padding: 10px 14px; cursor: move; touch-action: none; user-select: none; border-bottom: 1px solid #2a475e; }
      strong { flex: 1; font-size: 15px; color: #fff; }
      .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; padding: 12px 12px 4px; background: #171d29; }
      .stat { background: #2a475e; border: 1px solid #3d5a73; border-radius: 10px; padding: 10px 12px; }
      .stat-num { font-size: 22px; font-weight: 800; color: #fff; line-height: 1.2; font-variant-numeric: tabular-nums; }
      .stat-label { font-size: 11px; color: #8f98a3; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .options { display: flex; flex-wrap: wrap; gap: 6px 14px; padding: 8px 12px; color: #c3d6cd; }
      label { display: inline-flex; align-items: center; gap: 5px; }
      .sort-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 8px 12px; border-top: 1px solid #232f3e; }
      .sort-row label { color: #8f98a3; font-size: 12px; }
      select.sort-select { background: #2a475e; color: #d6e2ec; border: 1px solid #3d5a73; border-radius: 8px; padding: 5px 8px; cursor: pointer; }
      .filter-btn { border-radius: 999px; padding: 4px 12px; font-size: 12px; }
      .filter-btn.active { background: #66c0f4; border-color: #66c0f4; color: #0f1922; font-weight: 700; }
      .progress-wrap { padding: 0 12px 4px; }
      .progress { height: 6px; background: #2a475e; border-radius: 3px; overflow: hidden; }
      .progress-fill { height: 100%; width: 0%; background: #66c0f4; border-radius: 3px; transition: width .25s ease; }
      .status, .summary { padding: 6px 12px; color: #8f98a3; font-size: 12px; }
      .summary { border-bottom: 1px solid #232f3e; }
      .scroll { flex: 1; overflow: auto; min-height: 0; }
      table { width: 100%; table-layout: fixed; border-collapse: collapse; }
      col.c-game { width: 110px; }
      col.c-level { width: 55px; }
      col.c-have { width: 50px; }
      col.c-miss { width: 45px; }
      col.c-advice { width: 115px; }
      col.c-buy { width: 70px; }
      col.c-drop { width: 65px; }
      col.c-net { width: 70px; }
      col.c-xp { width: 105px; }
      col.c-detail { width: auto; min-width: 175px; }
      /* v2.4.1 的教训：td/th 通用的 overflow: hidden 会把比格子宽的内容
         直接裁掉——建议 pill「卖散卡 (Sell)」左右都被切了一块，¥ 价也被切。
         所以这里去掉通用裁剪，只在游戏名（故意省略号）和表头保留裁剪；
         建议和金额格改成 overflow: visible，宁可多占一点也不许裁。 */
      td, th { padding: 8px 10px; text-align: left; vertical-align: middle; }
      td.game { overflow: hidden; }
      td.advice { overflow: visible; padding: 6px 4px; text-align: center; }
      td.num { overflow: visible; padding-inline: 6px; }
      th { padding-inline: 8px; overflow: hidden; }
      td.num { font-size: 12.5px; }
      td.num.xp { font-size: 12px; }
      td { border-bottom: 1px solid #232f3e; }
      th { position: sticky; top: 0; background: #2a475e; color: #fff; white-space: nowrap; z-index: 1; font-size: 12.5px; }
      tbody tr:nth-child(even) { background: rgba(255,255,255,.025); }
      tbody tr:hover { background: rgba(102,192,244,.10); }
      td.num { text-align: right; }
      .num { font-variant-numeric: tabular-nums; white-space: nowrap; }
      .pos { color: #90ba3c; }
      .neg { color: #e0776a; }
      a { color: #66c0f4; text-decoration: none; }
      a:hover { text-decoration: underline; }
      .game-cell { display: flex; align-items: center; gap: 4px; min-width: 0; }
      .game-cell a { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .foil-tag { flex: none; display: inline-block; margin-left: 0; padding: 1px 7px; border-radius: 999px; background: #3a2f14; color: #d8b26a; font-size: 11px; font-weight: 700; vertical-align: 1px; white-space: nowrap; }
      .foil td:first-child a { color: #d8b26a; }
      tr.done { opacity: .55; }
      /* pill 绝不裁剪：inline-flex + 允许换行，中文一行、英文一行也行，
         哪怕字体比预期宽一号也不会少一块；格子本身也已是 overflow: visible。 */
      .pill { display: inline-flex; flex-wrap: wrap; align-items: center; justify-content: center; column-gap: 3px; padding: 4px 8px; border-radius: 999px; font-size: 12px; font-weight: 700; line-height: 1.3; max-width: 100%; box-sizing: border-box; white-space: normal; text-align: center; overflow: visible; }
      .pill .pill-en { font-size: 11px; font-weight: 600; opacity: .85; white-space: nowrap; }
      .pill-craft { background: #90ba3c; color: #0f1922; }
      .pill-sell { background: #4a2b2b; color: #f2b8b5; }
      .pill-ready { background: #66c0f4; color: #0f1922; }
      .pill-max { background: #d8b26a; color: #0f1922; }
      .pill-warn { background: #3a3f4a; color: #efc58a; }
      /* 等级列：两行小标签——上行 Lv.N，下行 未合成 / 已合N次 / 已满级。
         55px 窄列，下行字号 10px 且不加空格（"已合3次"），保证不裁剪、不换行溢出。 */
      td.level { text-align: center; padding: 6px 2px; overflow: visible; }
      .lvl { display: inline-flex; flex-direction: column; align-items: center; gap: 1px; padding: 3px 4px; border-radius: 8px; font-size: 11px; line-height: 1.3; white-space: nowrap; }
      .lvl-top { font-weight: 800; font-size: 12px; }
      .lvl-sub { font-size: 10px; opacity: .85; }
      .lvl-none { background: #2a475e; color: #8f98a3; }
      .lvl-done { background: #1c3a5c; color: #66c0f4; }
      .lvl-max { background: #3a2f14; color: #d8b26a; }
      .cards { font-size: 12px; }
      .details { display: flex; flex-wrap: wrap; gap: 4px; max-height: 96px; overflow-y: auto; padding-right: 2px; scrollbar-width: thin; scrollbar-color: #3a5a7a #1b2838; }
      .details::-webkit-scrollbar { width: 8px; }
      .details::-webkit-scrollbar-track { background: #1b2838; }
      .details::-webkit-scrollbar-thumb { background: #3a5a7a; border-radius: 4px; border: 2px solid #1b2838; }
      .details::-webkit-scrollbar-thumb:hover { background: #66c0f4; }
      .chip { display: inline-flex; align-items: center; background: #2a475e; border: 1px solid #3d5a73; border-radius: 7px; padding: 2px 6px; margin: 0; font-size: 11px; line-height: 1.5; white-space: nowrap; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
      a.chip { display: inline-block; color: #9fdfc3; cursor: pointer; }
      a.chip:hover { text-decoration: underline; }
      .chip.more { cursor: pointer; background: #3d5a73; color: #d6e2ec; font-weight: 700; }
      .chip.more:hover { background: #66c0f4; color: #0f1922; }
      .market { display: block; margin-top: 4px; font-size: 11px; color: #8f98a3; }
      .warn { color: #efc58a; }
      footer { font-size: 12px; color: #8f98a3; line-height: 1.6; padding: 10px 14px; border-top: 1px solid #232f3e; }
      footer div + div { margin-top: 2px; }
      @media (max-width: 560px) { .stats { grid-template-columns: repeat(2, 1fr); } header { padding-inline: 10px; } header button { padding-inline: 8px; } }
`);
    const show = create('button', { type: 'button', class: 'show' }, 'Steam 补卡助手');
    const start = create('button', { type: 'button', class: 'go' }, '扫描 (Scan)');
    const hide = create('button', { type: 'button' }, '收起 (Hide)');
    const allPages = create('input', { type: 'checkbox' });
    const fresh = create('input', { type: 'checkbox' });
    const fast = create('input', { type: 'checkbox' });
    const status = create('div', { class: 'status', role: 'status' }, '点击「扫描」读取此页的卡牌徽章。(Click Scan to read badges on this page.)');
    const summary = create('div', { class: 'summary' }, '尚未扫描 (Not scanned yet)');
    const body = create('tbody');
    const headings = ['游戏', '等级', '已收集', '缺卡', '建议', '买卡', '掉落物', '盈亏', '经验成本', '缺卡明细'];
    const table = create('table', {},
      create('colgroup', {},
        create('col', { class: 'c-game' }),
        create('col', { class: 'c-level' }),
        create('col', { class: 'c-have' }),
        create('col', { class: 'c-miss' }),
        create('col', { class: 'c-advice' }),
        create('col', { class: 'c-buy' }),
        create('col', { class: 'c-drop' }),
        create('col', { class: 'c-net' }),
        create('col', { class: 'c-xp' }),
        create('col', { class: 'c-detail' }),
      ),
      create('thead', {}, create('tr', {},
        ...headings.map((heading) => create('th', { scope: 'col' }, heading))
      )), body);
    // ── 顶部 4 张统计卡片 ──
    const statBadges = create('div', { class: 'stat-num' }, '—');
    const statReady = create('div', { class: 'stat-num' }, '—');
    const statMissing = create('div', { class: 'stat-num' }, '—');
    const statCraft = create('div', { class: 'stat-num' }, '—');
    const stats = create('div', { class: 'stats' },
      create('div', { class: 'stat' }, statBadges, create('div', { class: 'stat-label' }, '徽章总数 (Badges)')),
      create('div', { class: 'stat' }, statReady, create('div', { class: 'stat-label' }, '已齐 (Ready)')),
      create('div', { class: 'stat' }, statMissing, create('div', { class: 'stat-label' }, '缺卡 (Missing)')),
      create('div', { class: 'stat' }, statCraft, create('div', { class: 'stat-label' }, '值得合 (Craft)')),
    );
    // ── 进度条 ──
    const progressFill = create('div', { class: 'progress-fill' });
    const progressWrap = create('div', { class: 'progress-wrap' },
      create('div', { class: 'progress' }, progressFill));
    // ── 排序 + 筛选 ──
    const sortSelect = create('select', { class: 'sort-select', 'aria-label': '排序方式 (Sort by)' },
      create('option', { value: 'buy' }, '买卡花费升序 (Buy cost ↑)'),
      create('option', { value: 'xp' }, '攒经验性价比 (XP cost ↑)'),
      create('option', { value: 'sell' }, '卖卡收益降序 (Sell value ↓)'),
      create('option', { value: 'missing' }, '缺卡最少 (Missing ↑)'),
      create('option', { value: 'level' }, '等级升序 (Level ↑)'),
    );
    const filterAll = create('button', { type: 'button', class: 'filter-btn active' }, '全部 (All)');
    const filterCraft = create('button', { type: 'button', class: 'filter-btn' }, '只看值得合 (Craft only)');
    const filterSell = create('button', { type: 'button', class: 'filter-btn' }, '只看卖散卡 (Sell only)');
    const sortRow = create('div', { class: 'sort-row' },
      create('label', {}, '排序 (Sort) ', sortSelect),
      filterAll, filterCraft, filterSell,
    );
    const bar = create('header', {}, create('strong', {}, 'Steam 补卡助手 (Steam Card Helper)'), start, hide);
    const panel = create('section', { class: 'panel', 'aria-label': 'Steam 补卡助手', hidden: '' },
      bar,
      stats,
      create('div', { class: 'options' },
        create('label', {}, allPages, '从第 1 页扫描全部徽章 (Scan all pages)'),
        create('label', {}, fresh, '重新取价 (Refresh prices)'),
        create('label', {}, fast, '只扫当前页 (Fast, current page only)'),
      ),
      sortRow,
      status, progressWrap, summary,
      create('div', { class: 'scroll', tabindex: '0', 'aria-label': '缺卡和市场报价' }, table),
      create('footer', {},
        create('div', {}, '报价为 Steam 当前在售最低参考价，已换算人民币，缓存最多 60 分钟。掉落物按到手价 ¥0.51 算（已扣 15% 手续费）。* = 同游戏均价估算。点击缺卡芯片可直接打开市场购买。'),
        create('div', {}, 'Prices are the lowest listings on Steam, converted to CNY, cached up to 60 min. Drop value is net ¥0.51 after 15% fee. * = average estimate. Click a missing-card chip to open its Market listing and buy it.'),
      ),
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

    // ── 排序 / 筛选状态：只对已扫出的数据重排，不重新扫描 ──
    let currentBadges = [];
    let currentResults = new Map();
    let currentSort = 'buy';
    let currentFilter = 'all';
    function metricFor(badge, result) {
      const r = result || {};
      const ready = badge.ready || r.missing?.length === 0;
      const level = badge.level ?? 0;
      const maxed = level >= 5;
      return {
        ready,
        // 已满级徽章无法再次合成，排序时不把它当成“可合成”钉在前面。
        craftable: ready && !maxed,
        level,
        maxed,
        cost: typeof r.buyTotal === 'number' ? r.buyTotal : Infinity,
        // Lv.5 已满级：合成不再给经验，攒经验排序里排最后。
        xp: maxed ? Infinity : ready ? 0 : (typeof r.xpCost === 'number' ? r.xpCost : Infinity),
        sell: typeof r.sellOwned === 'number' ? r.sellOwned : 0,
        profit: typeof r.netVsSell === 'number' ? r.netVsSell : -Infinity,
        missing: typeof r.missing?.length === 'number' ? r.missing.length : (badge.total - badge.have),
      };
    }
    function applySortAndFilter() {
      if (!currentBadges.length) return;
      let list = [...currentBadges];
      if (currentFilter === 'craft') {
        list = list.filter((b) => currentResults.get(b)?.worthCraft);
      } else if (currentFilter === 'sell') {
        list = list.filter((b) => {
          const r = currentResults.get(b);
          const ready = b.ready || r?.missing?.length === 0;
          return !ready && r && !r.worthCraft && typeof r.buyTotal === 'number';
        });
      }
      const m = (b) => metricFor(b, currentResults.get(b));
      list.sort((a, b) => {
        const A = m(a), B = m(b);
        if (currentSort === 'sell') return B.sell - A.sell || a.name.localeCompare(b.name, 'zh-CN');
        // 等级升序：没合成过的排最前，Lv.1、Lv.2……依次往后，Lv.5 最后。
        if (currentSort === 'level') return A.level - B.level || a.name.localeCompare(b.name, 'zh-CN');
        if (A.craftable !== B.craftable) return Number(B.craftable) - Number(A.craftable);
        if (currentSort === 'xp') return A.xp - B.xp;
        if (currentSort === 'missing') return A.missing - B.missing;
        return A.cost - B.cost;
      });
      body.replaceChildren(...list.map((badge) => rowFor(badge, currentResults.get(badge))));
    }
    sortSelect.addEventListener('change', () => { currentSort = sortSelect.value; applySortAndFilter(); });
    function setFilter(mode, btn) {
      currentFilter = mode;
      for (const b of [filterAll, filterCraft, filterSell]) b.classList.toggle('active', b === btn);
      applySortAndFilter();
    }
    filterAll.addEventListener('click', () => setFilter('all', filterAll));
    filterCraft.addEventListener('click', () => setFilter('craft', filterCraft));
    filterSell.addEventListener('click', () => setFilter('sell', filterSell));
    fast.addEventListener('change', () => { allPages.disabled = fast.checked; });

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
      fast.disabled = true;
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
        // 汇率并行预取：不阻塞徽章列表扫描，第一次需要换算时再等它回来。
        fxReadyPromise = loadFx();
        progressFill.style.width = '0%';
        statBadges.textContent = '—'; statReady.textContent = '—';
        statMissing.textContent = '—'; statCraft.textContent = '—';
        const scan = await scanBadges(allPages.checked && !fast.checked, controller, status);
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
            progressFill.style.width = Math.round(finished / Math.max(1, pending.length) * 100) + '%';
          }
        }
        await Promise.all([worker(), worker(), worker(), worker()]);

        currentBadges = scan.badges;
        currentResults = results;
        progressFill.style.width = '100%';
        applySortAndFilter();
        saveCache(cache);

        const nowReady = scan.badges.filter((badge) => badge.ready || results.get(badge)?.missing?.length === 0).length;
        const missingCount = pending.reduce((sum, badge) =>
          sum + (results.get(badge)?.missing?.length ?? (badge.total - badge.have)), 0);
        const craftCount = [...results.values()].filter((r) => r.worthCraft).length;
        const totalBest = [...results.values()].reduce((s, r) =>
          s + (typeof r.bestProfit === 'number' ? r.bestProfit : 0), 0);
        const pricedCount = [...results.values()].filter((r) => typeof r.buyTotal === 'number').length;
        const maxedCount = scan.badges.filter((badge) => (badge.level ?? 0) >= 5).length;
        statBadges.textContent = String(scan.badges.length);
        statReady.textContent = String(nowReady);
        statMissing.textContent = String(missingCount);
        statCraft.textContent = String(craftCount);
        summary.textContent = '已识别 ' + scan.badges.length + ' 套 (Badges) · 已齐 ' + nowReady +
          ' 套 (Ready) · 缺 ' + missingCount + ' 张 (Missing) · 值得合 ' + craftCount +
          ' 个 (Craft) · 按建议操作总收益 ' + cnyText(totalBest) + ' (Total best profit)' +
          ' · 可完整核价 ' + pricedCount + ' 套 · 已满级 ' + maxedCount + ' 套 (Maxed)';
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
        fast.disabled = false;
        start.textContent = '重新扫描 (Rescan)';
      }
    });
  }

  mount();
})();
