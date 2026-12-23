/* Web 检索/抓取：让模型可以查公开文档、芯片手册页面、GitHub 仓库/README/issue（只读）。
 * 默认走主进程注入的 fetchImpl（Electron net.fetch），自动使用系统代理与证书，解决 Node fetch 的证书/代理失败；
 * 搜索优先 Bing HTML（国内网络通常可达），失败再回退 DuckDuckGo，并在需要时补充 GitHub 仓库搜索 API。 */

function pickFetch(opts) {
  if (opts && typeof opts.fetchImpl === 'function') return opts.fetchImpl;
  if (typeof globalThis.__kbFetch === 'function') return globalThis.__kbFetch;
  return globalThis.fetch.bind(globalThis);
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n) || 32))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCharCode(parseInt(n, 16) || 32));
}

function htmlToText(html) {
  let s = String(html || '');
  s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');
  s = s.replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article)[^>]*>/gi, '\n');
  s = s.replace(/<li[^>]*>/gi, '\n- ');
  s = s.replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s);
  return s.replace(/\r/g, '').split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).filter(Boolean).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function validateUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    if (!/^https?:$/.test(u.protocol)) return null;
    return u;
  } catch (_e) { return null; }
}

function errMsg(e) {
  const cause = e && e.cause ? (e.cause.code || e.cause.message || '') : '';
  return `${e && e.message ? e.message : e}${cause ? `（${cause}）` : ''}`;
}

function parseBing(html, max) {
  const results = [];
  const blocks = String(html || '').split(/<li class="b_algo"/i).slice(1);
  for (const block of blocks) {
    if (results.length >= max) break;
    const h2 = /<h2[^>]*>([\s\S]*?)<\/h2>/i.exec(block);
    if (!h2) continue;
    const hrefM = /href="([^"]+)"/i.exec(h2[1]);
    if (!hrefM) continue;
    let href = decodeEntities(hrefM[1]);
    // Bing 跳转链接还原
    try {
      const bu = new URL(href);
      if (/bing\.com$/i.test(bu.hostname) && /\/ck\/a/i.test(bu.pathname)) {
        const enc = bu.searchParams.get('u');
        if (enc && enc.startsWith('a1')) {
          const b64 = enc.slice(2).replace(/-/g, '+').replace(/_/g, '/');
          const dec = Buffer.from(b64, 'base64').toString('utf8');
          if (/^https?:\/\//i.test(dec)) href = dec;
        }
      }
    } catch (_e) { /* ignore */ }
    if (!/^https?:\/\//i.test(href)) continue;
    const title = decodeEntities(h2[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    const after = block.slice(h2.index + h2[0].length);
    const pm = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(after);
    const snippet = pm ? decodeEntities(pm[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim().slice(0, 240) : '';
    if (title && !results.some((r) => r.url === href)) results.push({ title: title.slice(0, 140), url: href, snippet });
  }
  return results;
}

function parseDuckDuckGo(html, max) {
  const results = [];
  const re = /<a[^>]+class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) && results.length < max) {
    let href = decodeEntities(m[1]);
    if (href.startsWith('//')) href = 'https:' + href;
    try {
      const u = new URL(href);
      if (u.hostname.includes('duckduckgo.com') && u.searchParams.get('uddg')) href = decodeURIComponent(u.searchParams.get('uddg'));
    } catch (_e) { /* ignore */ }
    const title = decodeEntities(String(m[2]).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    const after = html.slice(m.index + m[0].length, m.index + m[0].length + 1500);
    const sm = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/i.exec(after);
    const snippet = sm ? decodeEntities(String(sm[1]).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim().slice(0, 240) : '';
    if (href && title && !results.some((r) => r.url === href)) results.push({ title: title.slice(0, 140), url: href, snippet });
  }
  return results;
}

async function githubRepoSearch(query, max, doFetch, signal) {
  const q = String(query || '').replace(/site:github\.com/ig, '').replace(/github/ig, ' ').trim() || String(query || '').trim();
  if (!q) return [];
  try {
    const r = await doFetch(`https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&per_page=${Math.min(5, max)}`, {
      signal,
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'KittyBro/0.2', 'x-github-api-version': '2022-11-28' },
    });
    if (!r.ok) return [];
    const data = await r.json();
    return (Array.isArray(data.items) ? data.items : []).slice(0, max).map((it) => ({
      title: `${it.full_name}${it.description ? ' · ' + it.description : ''}`.slice(0, 160),
      url: it.html_url || `https://github.com/${it.full_name}`,
      snippet: [
        it.language ? `语言 ${it.language}` : '',
        `★ ${it.stargazers_count || 0}`,
        it.updated_at ? `更新 ${String(it.updated_at).slice(0, 10)}` : '',
        it.description || '',
      ].filter(Boolean).join(' · ').slice(0, 240),
      source: 'github',
    }));
  } catch (_e) { return []; }
}

/* GitHub 仓库页 / blob 页特殊处理：走 API + raw，避免抓 JS 壳页面或私有/证书问题 */
async function fetchGithubSpecial(u, doFetch, signal, maxChars) {
  const parts = u.pathname.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');
  const apiHeaders = { accept: 'application/vnd.github+json', 'user-agent': 'KittyBro/0.2', 'x-github-api-version': '2022-11-28' };
  if (parts[2] === 'blob' && parts.length >= 5) {
    const rest = parts.slice(3).join('/');
    const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${rest}`;
    const r = await doFetch(rawUrl, { signal, headers: { 'user-agent': 'KittyBro/0.2' } });
    if (!r.ok) return null;
    const raw = await r.text();
    const text = raw.slice(0, maxChars);
    return {
      ok: true, status: r.status, url: u.toString(), final_url: rawUrl, content_type: 'text/plain',
      title: `${owner}/${repo}/${parts.slice(4).join('/')}`, chars: raw.length, text, truncated: raw.length > maxChars, via: 'github-raw',
    };
  }
  if (parts.length === 2) {
    const infoR = await doFetch(`https://api.github.com/repos/${owner}/${repo}`, { signal, headers: apiHeaders });
    if (!infoR.ok) return null;
    const info = await infoR.json();
    let readme = '';
    try {
      const rr = await doFetch(`https://api.github.com/repos/${owner}/${repo}/readme`, { signal, headers: { ...apiHeaders, accept: 'application/vnd.github.raw' } });
      if (rr.ok) readme = await rr.text();
    } catch (_e) { /* ignore */ }
    const head = [
      `仓库: ${info.full_name || `${owner}/${repo}`}`,
      info.description ? `简介: ${info.description}` : '',
      `默认分支: ${info.default_branch || ''} · 语言: ${info.language || ''} · 星标: ${info.stargazers_count ?? 0}`,
      `链接: ${info.html_url || `https://github.com/${owner}/${repo}`}`,
      readme ? '\n--- README ---\n' : '',
    ].filter(Boolean).join('\n');
    const full = head + (readme || '');
    const text = full.slice(0, maxChars);
    return {
      ok: true, status: 200, url: u.toString(), final_url: info.html_url || u.toString(), content_type: 'text/markdown',
      title: info.full_name || `${owner}/${repo}`, chars: full.length, text, truncated: full.length > maxChars, via: 'github-api',
    };
  }
  return null;
}

async function fetchWeb(opts) {
  const a = opts || {};
  const doFetch = pickFetch(a);
  const u = validateUrl(a.url);
  if (!u) return { ok: false, error: 'URL 不合法：仅支持 http:// 或 https://' };
  const maxChars = Math.max(500, Math.min(20000, Number(a.max_chars) || 6000));
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (_e) { /* ignore */ } }, 20000);
  try {
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    if (host === 'github.com') {
      try {
        const gh = await fetchGithubSpecial(u, doFetch, ctrl.signal, maxChars);
        if (gh) return gh;
      } catch (_e) { /* 回退普通抓取 */ }
    }
    const res = await doFetch(u.toString(), {
      method: 'GET', redirect: 'follow', signal: ctrl.signal,
      headers: { 'user-agent': 'KittyBro/0.2 (+desktop embedded agent)', accept: 'text/html,text/plain,application/json,application/xml;q=0.9,*/*;q=0.5' },
    });
    const ct = String(res.headers.get('content-type') || '');
    const buf = await res.arrayBuffer();
    const slice = Buffer.from(buf).subarray(0, 700 * 1024);
    const raw = slice.toString('utf8');
    let title = '';
    let text = raw;
    if (/html|xml/i.test(ct) || /^\s*<!doctype html|^\s*<html/i.test(raw)) {
      const tm = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw);
      title = tm ? decodeEntities(tm[1]).replace(/\s+/g, ' ').trim().slice(0, 160) : '';
      text = htmlToText(raw);
    } else if (/json/i.test(ct)) {
      try { text = JSON.stringify(JSON.parse(raw), null, 2); } catch (_e) { /* keep raw */ }
    } else {
      text = decodeEntities(raw);
    }
    const fullLen = text.length;
    return {
      ok: res.ok, status: res.status, url: u.toString(), final_url: res.url || u.toString(),
      content_type: ct.split(';')[0] || '', title, chars: fullLen,
      text: text.slice(0, maxChars), truncated: fullLen > maxChars,
      ...(res.ok ? {} : { error: `HTTP ${res.status}` }),
    };
  } catch (e) {
    const msg = e && e.name === 'AbortError' ? '请求超时（20s）' : errMsg(e);
    return { ok: false, url: u.toString(), error: `抓取失败：${msg}（检查网络/URL，或换公开镜像/raw 链接）` };
  } finally { clearTimeout(timer); }
}

async function searchWeb(opts) {
  const a = opts || {};
  const doFetch = pickFetch(a);
  const q = String(a.query || '').trim();
  if (!q) return { ok: false, error: '缺少搜索关键词 query' };
  const max = Math.max(1, Math.min(10, Number(a.max_results) || 5));
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (_e) { /* ignore */ } }, 20000);
  try {
    let results = [];
    let provider = '';
    const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';
    // 1) Bing HTML（通常可达）
    try {
      const res = await doFetch(`https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=zh-Hans`, { signal: ctrl.signal, headers: { 'user-agent': ua, accept: 'text/html' } });
      if (res.ok) {
        const html = await res.text();
        const r = parseBing(html, max);
        if (r.length) { results = r; provider = 'bing'; }
      }
    } catch (_e) { /* try fallback */ }
    // 2) 明确搜索 GitHub/仓库时直接补充 GitHub 仓库搜索 API（public，无登录），结果排在最前
    if (/(github|仓库|repo|site:github)/i.test(q)) {
      const gh = await githubRepoSearch(q, Math.min(5, max), doFetch, ctrl.signal);
      if (gh.length) {
        results = [...gh, ...results.filter((x) => !gh.some((g) => g.url === x.url))].slice(0, max);
        provider = provider ? `${provider}+github` : 'github';
      }
    }
    // 3) 兜底 DuckDuckGo HTML
    if (!results.length) {
      try {
        const res = await doFetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, { signal: ctrl.signal, headers: { 'user-agent': ua } });
        if (res.ok) {
          const html = await res.text();
          const r = parseDuckDuckGo(html, max);
          if (r.length) { results = r; provider = 'duckduckgo'; }
        }
      } catch (_e) { /* ignore */ }
    }
    if (!results.length) {
      return { ok: false, error: '搜索失败：Bing / DuckDuckGo / GitHub 均未返回结果（可能网络受限）', hint: '可直接用 web_fetch 抓取已知 URL（例如 https://github.com/owner/repo）。' };
    }
    return { ok: true, query: q, results, count: results.length, provider, note: '使用 web_fetch 读取具体页面（返回内容为纯文本摘要）。' };
  } catch (e) {
    const msg = e && e.name === 'AbortError' ? '请求超时（20s）' : errMsg(e);
    return { ok: false, error: `搜索失败：${msg}`, hint: '可能是网络限制；可直接用 web_fetch 抓取已知 URL。' };
  } finally { clearTimeout(timer); }
}

module.exports = { fetchWeb, searchWeb, htmlToText, parseBing, parseDuckDuckGo };
