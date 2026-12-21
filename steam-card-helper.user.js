// ==UserScript==
// @name         Steam 补卡助手 - Steam Card Helper
// @namespace    https://github.com/yuguanghang516/steam-card-helper
// @version      2.5.4
// @description  Steam 徽章补卡助手：扫描徽章页、核对卡价与合成成本。Steam badge helper: scan badges and compare card prices and crafting costs.
// @description:zh  Steam 徽章补卡助手：扫描徽章页、核对卡价与合成成本
// @description:en  Steam badge helper: scan badges and compare card prices and crafting costs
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

  const cacheKey = 'steam-card-helper:market:v3';
  const panelKey = 'steam-card-helper:panel:v2';
  const fxCacheKey = 'steam-card-helper:fx:v3';
  const scenarioKey = 'steam-card-helper:drop-net:v1';
  const marketInterval = 450;
  const maxTargetedQueries = 3;

  const currencies = {
    1: { code: 'USD', symbol: /^\s*(?:US\s*)?\$\s*([\d,.]+)\s*$/ },
    2: { code: 'GBP', symbol: /^\s*£\s*([\d,.]+)\s*$/ },
    3: { code: 'EUR', symbol: /^\s*€?\s*([\d,.]+)\s*€?\s*$/ },
    8: { code: 'JPY', symbol: /^\s*[¥￥]\s*([\d,.]+)\s*$/, whole: true },
    23: { code: 'CNY', symbol: /^\s*(?:CN\s*)?[¥￥]\s*([\d,.]+)\s*$/ },
  };

  const clean = (value) => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';

  const money = (quote) => new Intl.NumberFormat('zh-CN', {
    style: 'currency', currency: quote.code, currencyDisplay: 'code',
  }).format(quote.units / (quote.code === 'JPY' ? 1 : 100));
  const cnyText = (value) => new Intl.NumberFormat('zh-CN', {
    style: 'currency', currency: 'CNY',
  }).format(value);

  async function loadFx(signal) {
    const base = { CNY: 1 };
    try {
      const cached = JSON.parse(localStorage.getItem(fxCacheKey) || 'null');
      if (cached && Date.now() - cached.time < 24 * 60 * 60 * 1000) {
        return { ...cached.rates, ...base };
      }
    } catch {}
    try {
      const response = await fetch('https://open.er-api.com/v6/latest/USD', {
        credentials: 'omit', referrerPolicy: 'no-referrer',
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      });
      if (!response.ok) return base;
      const { rates } = await response.json();
      if (!Number.isFinite(rates?.CNY) || rates.CNY <= 0) return base;
      const converted = { ...base, USD: rates.CNY };
      for (const code of ['EUR', 'GBP', 'JPY']) {
        if (Number.isFinite(rates[code]) && rates[code] > 0) converted[code] = rates.CNY / rates[code];
      }
      try { localStorage.setItem(fxCacheKey, JSON.stringify({ time: Date.now(), rates: converted })); } catch {}
      return converted;
    } catch {
      return base;
    }
  }

  function quoteToCNY(quote, rates) {
    const rate = rates[quote?.code];
    if (!Number.isFinite(rate) || rate <= 0 || !Number.isSafeInteger(quote.units) || quote.units < 0) return null;
    return quote.units * rate / (quote.code === 'JPY' ? 1 : 100);
  }

  function delayUntil(time, signal) {
    signal.throwIfAborted();
    const wait = time - Date.now();
    if (wait <= 0) return;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', stop);
        resolve();
      }, wait);
      function stop() {
        clearTimeout(timer);
        reject(signal.reason);
      }
      signal.addEventListener('abort', stop, { once: true });
    });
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


  function badgeLevel(scope) {
    const current = scope.querySelector('.badge_current') ?? scope;
    if (current.querySelector('.badge_empty_circle')) return 0;
    const description = current.querySelector('.badge_info_description');
    if (!description) return null;
    const text = clean([...description.children]
      .filter((element) => !element.matches('.badge_info_title, .badge_info_unlocked'))
      .map((element) => element.textContent).join(' '));
    const match = text.match(/\bLevel\s+(\d+)\s*,\s*[\d,]+\s*XP\b/i) ||
      text.match(/(?:等级\s*(\d+)|(\d+)\s*级)\s*[，,]\s*[\d,]+\s*(?:点\s*)?经验/u);
    return match ? Number(match[1] ?? match[2]) : null;
  }

  function badgeState(scope, level, foil) {
    if (scope.querySelector('.badge_craft_button')) return 'ready';
    if (foil && level >= 1) return 'maxed';
    if (!foil && level === 5) return 'maxed';
    if (level === null || (!foil && level > 5)) return 'verify';
    return 'open';
  }

  function collectBadges(doc, base, records) {
    let unrecognized = 0;
    for (const row of doc.querySelectorAll('.badge_row')) {
      const link = row.querySelector('a[href*="/gamecards/"]');
      const url = link ? communityUrl(link.getAttribute('href'), base) : null;
      const match = url?.pathname.match(/^(\/(?:id\/[^/]+|profiles\/\d+|my))\/gamecards\/(\d+)\/?$/);
      if (!match || match[1] !== ownerPath) { unrecognized++; continue; }

      const appid = match[2];
      const foil = url.searchParams.get('border') === '1';
      const key = appid + ':' + Number(foil);
      if (records.has(key)) continue;
      const progress = clean(row.querySelector('.badge_progress_info, .badge_progress_info_bold')?.textContent);
      const text = clean(row.textContent);
      const counts = progress.match(/(\d+)\s*(?:\/|of)\s*(\d+)/i) ||
        text.match(/(?:已收集到?|收集了)\s*(\d+)\s*(?:\/|张[，, ]*共)\s*(\d+)/u) ||
        text.match(/(\d+)\s*(?:\/|of)\s*(\d+)\s+cards collected/i);
      const have = counts ? Number(counts[1]) : null;
      const total = counts ? Number(counts[2]) : null;
      const validCounts = Number.isSafeInteger(have) && Number.isSafeInteger(total) && total > 0 && have <= total;
      const level = badgeLevel(row);
      const title = row.querySelector('.badge_title')?.cloneNode(true);
      title?.querySelectorAll('.badge_view_details').forEach((node) => node.remove());
      url.hash = '';
      url.searchParams.set('l', 'english');
      let state = badgeState(row, level, foil);
      if (state === 'open' && validCounts && have === total) state = 'ready';
      records.set(key, {
        appid, foil, url, level, state,
        name: clean(title?.textContent) || 'App ' + appid,
        have: validCounts ? have : null, total: validCounts ? total : null,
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
        if (allPages && Number(page.url.searchParams.get('p') || 1) !== pages + 1) {
          throw new Error('徽章分页跳转异常，已停止翻页');
        }
        if (page.url.pathname.replace(/\/$/, '') !== ownerPath + '/badges' ||
            (!page.doc.querySelector('.badge_row') && page.doc !== document)) {
          throw new Error('返回的页面没有徽章列表');
        }
        ignored += collectBadges(page.doc, page.url, records);
        status.textContent = '正在整理徽章列表，已读取 ' + (++pages) + ' 页';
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
    const names = new Set();
    for (const item of doc.querySelectorAll('.badge_card_set_card')) {
      const title = item.querySelector('.badge_card_set_title, .badge_card_set_text')?.cloneNode(true);
      const qty = clean(title?.querySelector('.badge_card_set_text_qty')?.textContent).match(/^\((\d+)\)$/);
      title?.querySelectorAll('.badge_card_set_text_qty').forEach((node) => node.remove());
      const name = clean(title?.textContent);
      if (!name || names.has(name)) throw new Error('Steam 卡牌列表含空白或重复名称');
      names.add(name);
      const unowned = item.classList.contains('unowned');
      const owned = item.classList.contains('owned');
      const quantity = qty ? Number(qty[1]) : unowned ? 0 : owned ? 1 : null;
      if (!Number.isSafeInteger(quantity)) throw new Error('无法读取卡片数量');
      cards.push({ name, owned: quantity > 0 });
    }
    if (!cards.length) throw new Error('Steam 未返回卡牌列表，请检查访问权限');
    return cards;
  }

  function marketUrl(appid, term = '') {
    const url = new URL('/market/search', origin);
    url.search = new URLSearchParams({
      appid: '753', category_Game: 'app_' + appid,
      category_item_class: 'item_class_2', l: 'english',
    });
    if (term) url.searchParams.set('q', term);
    return url;
  }

  function parseQuote(listing) {
    const format = currencies[listing.eCurrency];
    const raw = typeof listing.strMinSellSubtotal === 'string' ? listing.strMinSellSubtotal.trim() : '';
    if (!format || !(listing.cSellOrders > 0) || (format.code === 'EUR' && !raw.includes('€'))) return null;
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


  function getListings(doc, appid, term = '') {
    const raw = doc.querySelector('script#valve-ssr-data[type="application/json"]')?.textContent;
    if (!raw) throw new Error('Steam 市场没有返回报价数据');
    const stored = JSON.parse(raw).renderContext?.queryData;
    const data = typeof stored === 'string' ? JSON.parse(stored) : stored;
    const query = data?.queries?.find((entry) => {
      const [key, params] = entry.queryKey || [];
      return key === 'market_search' && params?.appid === 753 &&
        clean(params.strQuery) === term &&
        params.filters?.Game?.includes('app_' + appid) &&
        params.filters?.item_class?.includes('item_class_2');
    });
    const pages = query?.state?.data?.pages;
    if (!Array.isArray(pages) || !pages.length) throw new Error('未找到此游戏的市场报价列表');

    const items = new Map();
    for (const listing of pages.flatMap((page) => page.results || [])) {
      if (typeof listing?.strHash !== 'string' || !listing.strHash.startsWith(appid + '-')) continue;
      const type = clean(listing.asset_description?.type);
      if (!/\bTrading Card$/i.test(type)) continue;
      const foil = /\bFoil Trading Card$/i.test(type);
      const marketName = listing.strHash.slice(appid.length + 1);
      const name = clean(foil
        ? marketName.replace(/^\(Foil\)\s*|\s+\(Foil(?: Trading Card)?\)$/gi, '')
        : marketName.replace(/\s+\(Trading Card\)$/i, ''));
      if (!name) continue;
      const quote = parseQuote(listing);
      const fees = [listing.unSteamFee, listing.unPublisherFee];
      const fee = fees.reduce((sum, value) => sum + value, 0);
      const sell = quote && fees.every((value) => Number.isSafeInteger(value) && value >= 0) &&
        fee < quote.units ? { code: quote.code, units: quote.units - fee } : null;
      items.set(listing.strHash, { name, foil, quote, sell, hash: listing.strHash });
    }
    return [...items.values()];
  }

  function cardQuote(items, name, foil) {
    const matches = [...items.values()].filter((item) => item.foil === foil && item.name === name);
    return matches.length === 1 ? matches[0] : null;
  }

  async function listingsForCards(badge, cards, quotesFor, signal) {
    const initial = await quotesFor(badge.appid);
    const items = new Map(initial.map((item) => [item.hash, item]));
    const unresolved = [...cards].sort((a, b) => Number(a.owned) - Number(b.owned))
      .filter((card) => !cardQuote(items, card.name, badge.foil));
    let error = '';
    for (const card of unresolved.slice(0, maxTargetedQueries)) {
      try {
        for (const item of await quotesFor(badge.appid, card.name)) items.set(item.hash, item);
      } catch (cause) {
        if (signal.aborted) break;
        error = cause.name === 'TimeoutError' ? '部分市场查询超时' : '部分市场查询失败';
      }
    }
    return { items, error };
  }

  function sumComplete(values) {
    return values.every(Number.isFinite) ? values.reduce((total, value) => total + value, 0) : null;
  }


  function link(url, label, className = '') {
    return create('a', { href: url, class: className, target: '_blank', rel: 'noopener noreferrer' }, label);
  }

  function cardDetailLine(card, badge) {
    const listing = card.listing;
    const url = listing
      ? origin + '/market/listings/753/' + encodeURIComponent(listing.hash)
      : marketUrl(badge.appid, card.name);
    let price = '待核价';
    if (listing?.quote) {
      const original = money(listing.quote);
      price = listing.quote.code === 'CNY' ? cnyText(card.cny)
        : card.cny == null ? original : '约 ' + cnyText(card.cny) + ' (' + original + ')';
    }
    const element = link(url, card.name + ' · ' + price, 'chip');
    element.title = card.name + (listing ? ' · 查看市场挂单' : ' · 在市场搜索此卡');
    return element;
  }

  function metrics(badge, result, drop) {
    const state = result?.state ?? badge.state;
    const maxed = state === 'maxed';
    const total = result?.total ?? badge.total;
    const have = state === 'ready' ? total : result?.have ?? badge.have;
    const need = state === 'ready' ? 0 : total !== null && have !== null ? total - have : null;
    const craftable = state === 'open' || state === 'ready';
    const ready = craftable && (state === 'ready' || need === 0);
    const cost = ready ? 0 : craftable ? result?.buyTotal ?? null : null;
    const sell = result?.sellOwned ?? null;
    const costWithCards = cost !== null && sell !== null ? cost + sell : null;
    const difference = costWithCards !== null && drop !== null ? drop - costWithCards : null;
    return {
      state, maxed, have, total, need, ready, cost, sell, difference,
      level: result?.level ?? badge.level,
      xp: costWithCards === null ? null : costWithCards - (drop ?? 0),
      craft: difference !== null && difference > 0.000001,
      sellBetter: difference !== null && difference < -0.000001 && sell > 0,
    };
  }

  function rowFor(badge, result, drop) {
    const data = metrics(badge, result, drop);
    const title = link(badge.url, badge.name);
    title.title = badge.name;
    const gameCell = create('div', { class: 'game-cell' }, title);
    if (badge.foil) gameCell.append(create('span', { class: 'foil-tag' }, '闪亮 FOIL'));
    const checklist = create('td', { class: 'cards' });
    let advice = '待检查 (Pending)';
    let pill = 'pill-warn';
    if (data.maxed) { advice = '已满级 (Maxed)'; pill = 'pill-max'; }
    else if (data.state === 'noCards') advice = '无卡组 (No card set)';
    else if (data.state === 'verify') advice = '请核实等级 (Verify level)';
    else if (data.ready) { advice = '已集齐 (Ready)'; pill = 'pill-ready'; }
    else if (data.craft) { advice = '值得合 (Craft)'; pill = 'pill-craft'; }
    else if (data.sellBetter) { advice = '卖散卡 (Sell)'; pill = 'pill-sell'; }
    else if (data.cost !== null) advice = data.difference < 0 ? '补卡成本较高 (Higher cost)' : '已核价 (Priced)';
    else if (result?.error && !result.pricedMissing) advice = '读取失败 (Failed)';
    else if (result?.pricedMissing) advice = '待核价 (To price)';

    const cards = result?.pricedMissing || [];
    if (cards.length) {
      const details = create('div', { class: 'details' });
      for (const card of cards.slice(0, 6)) details.append(cardDetailLine(card, badge));
      if (cards.length > 6) {
        const more = create('button', { type: 'button', class: 'chip more' },
          '+还有 ' + (cards.length - 6) + ' 张 (Show more)');
        more.addEventListener('click', () => {
          for (const card of cards.slice(6)) details.append(cardDetailLine(card, badge));
          more.remove();
        });
        details.append(more);
      }
      checklist.append(details, link(marketUrl(badge.appid), '到市场核对 (Check market)', 'market'));
    }
    if (data.state === 'noCards') checklist.append(create('div', {}, 'Steam 未提供可补的卡牌'));
    if (result?.error) checklist.append(create('div', { class: 'warn' }, result.error));
    if (result?.changed) checklist.append(create('div', { class: 'warn' }, '进度以详情页为准 (Progress per detail page)'));

    const level = data.level;
    const levelClass = data.maxed ? 'lvl-max' : level > 0 ? 'lvl-done' : 'lvl-none';
    const levelText = data.state === 'noCards' ? 'Lv.' + level : level + ' 次';
    const levelCount = create('span', { class: 'lvl-top' }, level == null ? '—' : levelText);
    const levelLabel = create('span', { class: 'lvl ' + levelClass }, levelCount);
    if (data.maxed) levelLabel.append(create('span', { class: 'lvl-sub' }, '满级'));
    else if (level != null && (data.state === 'open' || data.state === 'ready')) {
      levelLabel.append(create('span', { class: 'lvl-sub' }, '下一级 Lv.' + (level + 1)));
      const remaining = (badge.foil ? 1 : 5) - level;
      if (remaining > 0) levelLabel.title = '还可合成 ' + remaining + ' 次';
    }
    const adviceMatch = advice.match(/^(.+?)\s*(\([^)]*\))$/);
    const adviceEl = create('span', { class: 'pill ' + pill },
      create('span', {}, adviceMatch[1]), create('span', { class: 'pill-en' }, adviceMatch[2]));
    const adviceCell = create('td', { class: 'advice' }, adviceEl);
    if (data.ready && (data.craft || data.sellBetter)) {
      adviceCell.append(create('div', { class: 'outcome ' + (data.craft ? 'pos' : 'neg') },
        data.craft ? '值得合' : '卖散卡'));
    }
    const buyText = data.cost !== null ? cnyText(data.cost) : cards.length ? '待核价' : '—';
    const netText = data.difference === null ? '—' : (data.difference > 0 ? '+' : '') + cnyText(data.difference);
    const netClass = data.difference > 0 ? 'pos' : data.difference < 0 ? 'neg' : '';
    const tr = create('tr', { class: [badge.foil ? 'foil' : '', data.ready ? 'done' : ''].filter(Boolean).join(' ') });
    tr.append(
      create('td', { class: 'game' }, gameCell),
      create('td', { class: 'level' }, levelLabel),
      create('td', { class: 'num' }, data.total ? data.have + '/' + data.total : '—'),
      create('td', { class: 'num' }, data.need === null || data.maxed ? '—' : String(data.need)),
      adviceCell,
      create('td', { class: 'num' }, buyText),
      create('td', { class: 'num' }, data.sell === null ? '—' : cnyText(data.sell)),
      create('td', { class: 'num ' + netClass }, netText),
      create('td', { class: 'num xp' }, data.xp === null ? '—' : cnyText(data.xp) + ' /100XP'),
      checklist,
    );
    return tr;
  }

  async function inspectBadge(badge, controller) {
    const result = {};
    try {
      const page = await readPage(badge.url, controller);
      if (page.url.pathname.replace(/\/$/, '') !== badge.url.pathname.replace(/\/$/, '') ||
          (page.url.searchParams.get('border') === '1') !== badge.foil) {
        throw new Error('详情页跳转了，无法确认卡组');
      }
      result.level = badgeLevel(page.doc) ?? badge.level;
      result.state = badgeState(page.doc, result.level, badge.foil);
      const cardSet = page.doc.querySelector('.badge_gamecard_page .badge_card_set_cards');
      if (result.state !== 'ready' && result.level > 0 && cardSet &&
          !cardSet.querySelector('.badge_card_set_card')) {
        result.state = 'noCards';
        return result;
      }
      if (result.state === 'maxed' || result.state === 'verify') return result;

      const cards = parseCards(page.doc);
      const have = cards.filter((card) => card.owned).length;
      const missing = cards.filter((card) => !card.owned);
      const changed = badge.have !== null && (have !== badge.have || cards.length !== badge.total);
      Object.assign(result, { have, total: cards.length, changed, pricedMissing: missing, cards });
      if (have === 0) result.sellOwned = 0;
      if (!missing.length) result.buyTotal = 0;
      else if (result.state === 'ready') result.state = 'open';
    } catch (error) {
      if (controller.signal.aborted) return null;
      if (result.state !== 'ready' && badge.state !== 'ready') result.state = 'failed';
      else result.state = 'ready';
      result.error = error.name === 'TimeoutError' ? 'Steam 响应超时' : error.message || '请求失败';
    }
    return result;
  }

  async function priceBadge(badge, result, signal, quotesFor, exchangeRates) {
    try {
      const { items, error } = await listingsForCards(badge, result.cards, quotesFor, signal);
      if (error) result.error = error;
      const rates = [...items.values()].some((item) => item.quote && item.quote.code !== 'CNY')
        ? await exchangeRates() : { CNY: 1 };
      if (!result.error && result.cards.some((card) => {
        const quote = cardQuote(items, card.name, badge.foil)?.quote;
        return quote && quoteToCNY(quote, rates) === null;
      })) result.error = '部分价格暂时只能显示原币';
      result.pricedMissing = result.pricedMissing.map((card) => {
        const listing = cardQuote(items, card.name, badge.foil);
        return { ...card, listing, cny: quoteToCNY(listing?.quote, rates) };
      });
      result.buyTotal = sumComplete(result.pricedMissing.map((card) => card.cny));
      result.sellOwned = sumComplete(result.cards.filter((card) => card.owned)
        .map((card) => quoteToCNY(cardQuote(items, card.name, badge.foil)?.sell, rates)));
    } catch (error) {
      if (!signal.aborted) {
        result.error = error.name === 'TimeoutError' ? 'Steam 市场响应超时' : error.message || '取价失败';
      }
    }
  }

  function keepPanelPosition(panel, bar) {
    const clamp = (value, limit) => Math.max(0, Math.min(value, limit));
    const fit = (left, top) => {
      const size = panel.getBoundingClientRect();
      panel.style.left = clamp(left, document.documentElement.clientWidth - size.width) + 'px';
      panel.style.top = clamp(top, document.documentElement.clientHeight - size.height) + 'px';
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
      .panel { display: flex; flex-direction: column; width: min(980px, 96vw); height: min(620px, calc(100vh - 24px)); max-width: calc(100% - 24px); max-height: calc(100% - 24px); min-width: min(320px, calc(100% - 24px)); min-height: min(240px, calc(100% - 24px)); resize: both; color: #d6e2ec; background: #171d29; border: 1px solid #2a475e; border-radius: 14px; overflow: hidden; box-shadow: 0 14px 44px #000a; font: 13.5px/1.5 "Segoe UI", system-ui, sans-serif; }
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
      .scope { display: flex; flex-wrap: wrap; gap: 2px 12px; }
      .scenario { width: 108px; color: #d6e2ec; background: #1b2838; border: 1px solid #3d5a73; border-radius: 6px; padding: 3px 6px; }
      .filter-btn { border-radius: 999px; padding: 4px 12px; font-size: 12px; }
      .filter-btn.active { background: #66c0f4; border-color: #66c0f4; color: #0f1922; font-weight: 700; }
      .progress-wrap { padding: 0 12px 4px; }
      .progress { height: 6px; background: #2a475e; border-radius: 3px; overflow: hidden; }
      .progress-fill { height: 100%; width: 0%; background: #66c0f4; border-radius: 3px; transition: width .25s ease; }
      .status, .summary { padding: 6px 12px; color: #8f98a3; font-size: 12px; }
      .summary { border-bottom: 1px solid #232f3e; }
      .scroll { flex: 1; overflow: auto; min-height: 0; }
      table { width: 100%; min-width: 880px; table-layout: fixed; border-collapse: collapse; }
      col.c-game { width: 100px; }
      col.c-level { width: 65px; }
      col.c-have { width: 50px; }
      col.c-miss { width: 45px; }
      col.c-advice { width: 115px; }
      col.c-buy { width: 70px; }
      col.c-sell { width: 85px; }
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
      thead th:nth-child(2) { white-space: normal; line-height: 1.25; font-size: 11px; }
      tbody tr:nth-child(even) { background: rgba(255,255,255,.025); }
      tbody tr:hover { background: rgba(102,192,244,.10); }
      td.num { text-align: right; }
      .num { font-variant-numeric: tabular-nums; white-space: nowrap; }
      .pos { color: #90ba3c; }
      .neg { color: #e0776a; }
      a { color: #66c0f4; text-decoration: none; }
      a:hover { text-decoration: underline; }
      .game-cell { display: flex; flex-direction: column; align-items: flex-start; gap: 3px; min-width: 0; }
      .game-cell a { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .foil-tag { flex: none; display: inline-block; margin-left: 0; padding: 1px 7px; border-radius: 999px; background: #3a2f14; color: #d8b26a; font-size: 11px; font-weight: 700; vertical-align: 1px; white-space: nowrap; }
      .foil td:first-child a { color: #d8b26a; }
      tr.done { background: rgba(102,192,244,.06); }
      .outcome { font-size: 11px; margin-top: 3px; }
      /* pill 绝不裁剪：inline-flex + 允许换行，中文一行、英文一行也行，
         哪怕字体比预期宽一号也不会少一块；格子本身也已是 overflow: visible。 */
      .pill { display: inline-flex; flex-wrap: wrap; align-items: center; justify-content: center; column-gap: 3px; padding: 4px 8px; border-radius: 999px; font-size: 12px; font-weight: 700; line-height: 1.3; max-width: 100%; box-sizing: border-box; white-space: normal; text-align: center; overflow: visible; }
      .pill .pill-en { font-size: 11px; font-weight: 600; opacity: .85; white-space: nowrap; }
      .pill-craft { background: #90ba3c; color: #0f1922; }
      .pill-sell { background: #4a2b2b; color: #f2b8b5; }
      .pill-ready { background: #66c0f4; color: #0f1922; }
      .pill-max { background: #d8b26a; color: #0f1922; }
      .pill-warn { background: #3a3f4a; color: #efc58a; }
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
      footer summary { cursor: pointer; }
      footer div { margin-top: 3px; }
      @media (max-width: 560px) { .stats { grid-template-columns: repeat(2, 1fr); } header { padding-inline: 10px; } header button { padding-inline: 8px; } }
`);
    const show = create('button', { type: 'button', class: 'show' }, 'Steam 补卡助手');
    const start = create('button', { type: 'button', class: 'go' }, '扫描 (Scan)');
    const hide = create('button', { type: 'button' }, '收起 (Hide)');
    const thisPage = create('input', { type: 'radio', name: 'scan-scope', checked: '' });
    const allPages = create('input', { type: 'radio', name: 'scan-scope' });
    const scope = create('div', { class: 'scope', role: 'group', 'aria-label': '扫描范围 (Scan scope)' },
      create('label', {}, thisPage, '当前页 (This page)'),
      create('label', {}, allPages, '全部徽章页 (All pages)'));
    const fresh = create('input', { type: 'checkbox' });
    const scenario = create('input', {
      class: 'scenario', type: 'number', min: '0', max: '1000000', step: '0.01',
      placeholder: '可选 (Optional)', inputmode: 'decimal',
    });
    try { scenario.value = localStorage.getItem(scenarioKey) ?? ''; } catch {}
    const status = create('div', { class: 'status', role: 'status' }, '点击「扫描」读取此页的卡牌徽章。(Click Scan to read badges on this page.)');
    const summary = create('div', { class: 'summary' }, '尚未扫描 (Not scanned yet)');
    const body = create('tbody');
    const headings = ['游戏', '合成次数 (Crafted)', '已收集', '缺卡', '建议', '补卡 (¥)', '散卡参考 (¥)',
      '合成差额', '经验成本', '缺卡明细'];
    const table = create('table', {},
      create('colgroup', {},
        create('col', { class: 'c-game' }),
        create('col', { class: 'c-level' }),
        create('col', { class: 'c-have' }),
        create('col', { class: 'c-miss' }),
        create('col', { class: 'c-advice' }),
        create('col', { class: 'c-buy' }),
        create('col', { class: 'c-sell' }),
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
      create('option', { value: 'sell' }, '散卡参考降序 (Sell estimate ↓)'),
      create('option', { value: 'missing' }, '缺卡最少 (Missing ↑)'),
      create('option', { value: 'level' }, '合成次数升序 (Crafted ↑)'),
    );
    const filterAll = create('button', { type: 'button', class: 'filter-btn active' }, '全部 (All)');
    const filterReady = create('button', { type: 'button', class: 'filter-btn' }, '只看已齐 (Ready only)');
    const filterCraft = create('button', { type: 'button', class: 'filter-btn' }, '只看值得合 (Craft only)');
    const filterSell = create('button', { type: 'button', class: 'filter-btn' }, '只看卖散卡 (Sell only)');
    const sortRow = create('div', { class: 'sort-row' },
      create('label', {}, '排序 (Sort) ', sortSelect),
      filterAll, filterReady, filterCraft, filterSell,
    );
    const bar = create('header', {}, create('strong', {}, 'Steam 补卡助手 (Steam Card Helper)'), start, hide);
    const panel = create('section', { class: 'panel', 'aria-label': 'Steam 补卡助手', hidden: '' },
      bar,
      stats,
      create('div', { class: 'options' },
        scope,
        create('label', {}, fresh, '重新取价 (Refresh prices)'),
        create('label', {}, '预计掉落到手 ¥ (Net drops) ', scenario),
      ),
      sortRow,
      status, progressWrap, summary,
      create('div', { class: 'scroll', tabindex: '0', 'aria-label': '缺卡和市场报价' }, table),
      create('footer', {}, create('details', {},
        create('summary', {}, '价格与经验成本说明 (Price notes)'),
        create('div', {}, '补卡按 Steam 最低在售价换算人民币。散卡参考为用于合成的已有卡各一张，按同价挂售并扣费估算。'),
        create('div', {}, '填入预计掉落净值后，合成差额 = 掉落 − 补卡 − 散卡参考。经验成本为每 100 XP 的补卡与散卡成本之和，填写掉落净值后减去该值。'),
        create('div', {}, 'Prices are based on lowest asks. Sell estimates deduct listed fees. Net difference compares crafting with selling the cards used. Quotes are cached for up to 60 min.'),
      )),
    );
    shadow.append(style, show, panel);
    document.body.append(host);
    const fitPanel = keepPanelPosition(panel, bar);
    function updateScope() {
      const current = new URL(location.href);
      scope.hidden = !(Number(current.searchParams.get('p')) > 1 || nextBadgePage(document, current));
      if (scope.hidden) thisPage.checked = true;
    }
    updateScope();

    show.addEventListener('click', () => {
      updateScope();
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

    let currentBadges = [];
    let currentResults = new Map();
    let currentFilter = 'all';
    let controller;

    function dropValue() {
      return scenario.value && scenario.validity.valid ? scenario.valueAsNumber : null;
    }

    function applySortAndFilter(render = true) {
      const drop = dropValue();
      const by = sortSelect.value;
      const rows = currentBadges.map((badge) => {
        const result = currentResults.get(badge);
        return { badge, result, ...metrics(badge, result, drop) };
      });
      let visible = currentFilter === 'all' ? rows : rows.filter((row) => row[currentFilter]);
      const field = { buy: 'cost', xp: 'xp', sell: 'sell', missing: 'need', level: 'level' }[by];
      const sortValue = (row) => row[field] == null || (by === 'missing' && row.maxed)
        ? Infinity : (by === 'sell' ? -row[field] : row[field]);
      visible = visible.sort((a, b) => sortValue(a) - sortValue(b) ||
        a.badge.name.localeCompare(b.badge.name, 'zh-CN'));
      if (render) {
        const visibleRows = visible.map(({ badge, result }) => rowFor(badge, result, drop));
        if (!visibleRows.length && rows.length) {
          visibleRows.push(create('tr', {}, create('td', { colspan: String(headings.length) }, '没有符合筛选条件的徽章')));
        }
        body.replaceChildren(...visibleRows);
      }

      const ready = rows.filter((row) => row.ready).length;
      const open = rows.filter((row) => row.state === 'open' || row.state === 'ready');
      const missing = open.reduce((sum, row) => sum + (row.need ?? 0), 0);
      const unknown = rows.filter((row) => !row.maxed && row.state !== 'noCards' && row.need === null).length;
      const noCards = rows.filter((row) => row.state === 'noCards').length;
      const craft = rows.filter((row) => row.craft).length;
      const priced = open.filter((row) => !row.ready && row.cost !== null).length;
      const maxed = rows.filter((row) => row.maxed).length;
      statBadges.textContent = String(rows.length);
      statReady.textContent = String(ready);
      statMissing.textContent = String(missing);
      statCraft.textContent = drop === null ? '—' : String(craft);
      summary.textContent = [
        '显示 ' + visible.length + '/' + rows.length + ' 套',
        '完整核价 ' + priced + ' 套',
        '已满级 ' + maxed + ' 套',
        noCards ? '无卡组 ' + noCards + ' 枚' : '',
        unknown ? unknown + ' 套进度待确认' : '',
      ].filter(Boolean).join(' · ');
    }

    sortSelect.addEventListener('change', () => applySortAndFilter());
    const filters = [
      [filterAll, 'all'], [filterReady, 'ready'], [filterCraft, 'craft'], [filterSell, 'sellBetter'],
    ];
    for (const [button, mode] of filters) {
      button.setAttribute('aria-pressed', String(mode === currentFilter));
      button.addEventListener('click', () => {
        currentFilter = mode;
        for (const [item] of filters) {
          item.classList.toggle('active', item === button);
          item.setAttribute('aria-pressed', String(item === button));
        }
        applySortAndFilter();
      });
    }
    scenario.addEventListener('input', () => {
      if (scenario.validity.valid) {
        try { localStorage.setItem(scenarioKey, scenario.value); } catch {}
      }
      if (currentBadges.length) applySortAndFilter();
    });

    const controls = [thisPage, allPages, fresh, scenario, sortSelect, ...filters.map(([button]) => button)];
    start.addEventListener('click', async () => {
      if (controller) {
        controller.abort(new Error('已停止扫描'));
        start.disabled = true;
        status.textContent = '正在停止扫描…';
        return;
      }

      updateScope();
      const run = new AbortController();
      controller = run;
      start.textContent = '停止 (Stop)';
      for (const input of controls) input.disabled = true;
      body.replaceChildren();
      summary.textContent = '正在扫描 (Scanning)…';
      for (const stat of [statBadges, statReady, statMissing, statCraft]) stat.textContent = '—';
      progressFill.style.width = '0%';
      currentBadges = [];
      currentResults = new Map();
      const cache = cachedQuotes();
      const inflight = new Map();
      const useCache = !fresh.checked;
      const drop = dropValue();
      let marketSlot = 0;
      let fxPromise;
      const exchangeRates = () => (fxPromise ??= loadFx(run.signal));

      async function quotesFor(appid, term = '') {
        const key = JSON.stringify([appid, term]);
        if (useCache && cache.has(key)) return cache.get(key).items;
        if (!inflight.has(key)) {
          const task = (async () => {
            const time = Math.max(Date.now(), marketSlot);
            marketSlot = time + marketInterval;
            await delayUntil(time, run.signal);
            run.signal.throwIfAborted();
            const url = marketUrl(appid, term);
            const page = await readPage(url, run);
            const items = getListings(page.doc, appid, term);
            if (!useCache && !term) {
              // 同一游戏的按卡名查询也可能保留旧报价。
              const prefix = JSON.stringify([appid]).slice(0, -1) + ',';
              for (const cachedKey of cache.keys()) {
                if (cachedKey.startsWith(prefix)) cache.delete(cachedKey);
              }
            }
            if (items.some((item) => item.quote)) cache.set(key, { time: Date.now(), items });
            else cache.delete(key);
            return items;
          })();
          inflight.set(key, task);
        }
        return inflight.get(key);
      }

      try {
        const scan = await scanBadges(allPages.checked, run, status);
        currentBadges = scan.badges;
        const pending = scan.badges.filter((badge) => badge.state !== 'maxed');
        const rows = new Map();
        for (const badge of scan.badges) {
          const row = rowFor(badge, null, drop);
          rows.set(badge, row);
          body.append(row);
        }

        function updateRow(badge, result) {
          currentResults.set(badge, result);
          const row = rowFor(badge, result, drop);
          rows.get(badge).replaceWith(row);
          rows.set(badge, row);
        }

        async function processRows(badges, process, label, from, to) {
          let cursor = 0;
          let finished = 0;
          async function worker() {
            while (!run.signal.aborted && cursor < badges.length) {
              const badge = badges[cursor++];
              const result = await process(badge);
              if (result) updateRow(badge, result);
              if (!run.signal.aborted) {
                finished++;
                status.textContent = label + ' ' + finished + '/' + badges.length + ' 套';
                progressFill.style.width = Math.round(from + (to - from) * finished / badges.length) + '%';
              }
            }
          }
          await Promise.all([worker(), worker(), worker()]);
          return finished;
        }

        const checked = await processRows(pending,
          (badge) => inspectBadge(badge, run), '正在核对持有卡牌', 0, 55);
        applySortAndFilter(false);

        const toPrice = pending.filter((badge) => currentResults.get(badge)?.cards);
        const priced = await processRows(toPrice, async (badge) => {
          const result = currentResults.get(badge);
          await priceBadge(badge, result, run.signal, quotesFor, exchangeRates);
          return result;
        }, '正在获取市场报价', 55, 99);

        if (!run.signal.aborted && scan.badges.length && !scan.pageError) progressFill.style.width = '100%';
        applySortAndFilter();

        const resultText = scan.badges.length
          ? '已扫描 ' + scan.pages + ' 页 · 核对持有 ' + checked + '/' + pending.length +
            ' 套 · 查询报价 ' + priced + '/' + toPrice.length + ' 套'
          : '这次没有识别到卡牌徽章';
        status.textContent = [...new Set([
          resultText, scan.ignored ? scan.ignored + ' 个条目无可识别卡组' : '',
          scan.pageError, run.signal.aborted ? run.signal.reason?.message : '',
        ].filter(Boolean))].join(' · ');
      } catch (error) {
        status.textContent = '扫描中断：' + (error.message || '未知错误');
      } finally {
        saveCache(cache);
        controller = null;
        for (const input of controls) input.disabled = false;
        start.disabled = false;
        start.textContent = '重新扫描 (Rescan)';
      }
    });
  }

  mount();
})();
