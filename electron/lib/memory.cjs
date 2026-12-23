/* 长期记忆 + 工程约定自动加载。
 * - 用户长期记忆（跨所有项目）：userData/memories/user/memory.json
 * - 工程长期记忆（按项目目录隔离，每个工程独立文件）：userData/memories/projects/<工程名>-<hash>/memory.json
 * - 自动加载项目内 AGENTS.md / CLAUDE.md / .cursorrules / .github/copilot-instructions.md / ai/contract.md 等约定 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function normKey(dir) {
  const s = path.resolve(String(dir || ''));
  return process.platform === 'win32' ? s.toLowerCase() : s;
}

function clipText(s, max) {
  const t = String(s == null ? '' : s).replace(/\r/g, '').replace(/[ \t]+/g, ' ').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
}

function safeFolderName(dir) {
  const base = path.basename(path.resolve(String(dir || 'project'))) || 'project';
  const clean = base.replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^\.+$/, '').slice(0, 28) || 'project';
  const hash = crypto.createHash('sha1').update(normKey(dir)).digest('hex').slice(0, 8);
  return `${clean}-${hash}`;
}

function createMemoryStore({ getUserDataPath }) {
  const baseDir = () => path.join(getUserDataPath(), 'memories');
  const userFile = () => path.join(baseDir(), 'user', 'memory.json');
  const projectDir = (dir) => path.join(baseDir(), 'projects', safeFolderName(dir));
  const projectFile = (dir) => path.join(projectDir(dir), 'memory.json');
  const legacyFile = () => path.join(getUserDataPath(), 'project-memory.json');

  function emptyData() { return { version: 2, updatedAt: 0, entries: [] }; }
  function readJson(file) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && typeof raw === 'object') {
        if (Array.isArray(raw.entries)) return { version: 2, updatedAt: Number(raw.updatedAt) || 0, entries: raw.entries.filter((e) => e && typeof e === 'object') };
        // 兼容旧版按目录 key 的 project-memory.json（只在被直接读取时兜底）
        if (raw.projects && typeof raw.projects === 'object') return { version: 2, updatedAt: 0, entries: [] };
      }
    } catch (_e) { /* ignore */ }
    return emptyData();
  }
  function writeJson(file, data) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
    } catch (_e) { /* ignore */ }
  }

  /* 旧版 project-memory.json → 迁移到按工程隔离的新文件（保留旧文件不删除） */
  function migrateLegacyProject(dir) {
    if (!dir) return null;
    try {
      const file = projectFile(dir);
      if (fs.existsSync(file)) return null;
      const legacy = JSON.parse(fs.readFileSync(legacyFile(), 'utf8'));
      const projects = legacy && legacy.projects && typeof legacy.projects === 'object' ? legacy.projects : null;
      if (!projects) return null;
      const key = normKey(dir);
      const hit = projects[key] || Object.values(projects).find((b) => b && b.dir && normKey(b.dir) === key);
      if (!hit || !Array.isArray(hit.entries) || !hit.entries.length) return null;
      const now = Date.now();
      const data = {
        version: 2, updatedAt: now, sourceDir: path.resolve(dir),
        entries: hit.entries.filter((e) => e && typeof e === 'object' && String(e.text || '').trim()).map((e, i) => ({
          id: String(e.id || ('mem' + now.toString(36) + i)),
          category: String(e.category || 'other'),
          text: clipText(e.text, 600),
          createdAt: Number(e.createdAt) || now,
          updatedAt: Number(e.updatedAt) || now,
        })),
      };
      writeJson(file, data);
      return data;
    } catch (_e) { return null; }
  }

  function readScope(scope, dir) {
    if (scope === 'user') return readJson(userFile());
    if (!dir) return emptyData();
    const file = projectFile(dir);
    if (fs.existsSync(file)) return readJson(file);
    const migrated = migrateLegacyProject(dir);
    return migrated || emptyData();
  }
  function fileFor(scope, dir) {
    return scope === 'user' ? userFile() : (dir ? projectFile(dir) : '');
  }
  function ensureScopeDir(scope, dir) {
    if (scope === 'user') return true;
    return !!dir;
  }

  function list(scope, dir) {
    const data = readScope(scope, dir);
    return data.entries.slice().sort((a, c) => (Number(c.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  }

  function add(scope, dir, input) {
    const sc = scope === 'user' ? 'user' : 'project';
    if (!ensureScopeDir(sc, dir)) throw new Error('尚未打开工程，无法写入工程长期记忆（可使用 scope=user 写入用户长期记忆）');
    const a = input || {};
    const category = clipText(a.category || 'other', 24) || 'other';
    const text = clipText(a.text || a.content || a.fact || '', 600);
    if (!text) throw new Error('缺少要记住的内容 text');
    const file = fileFor(sc, dir);
    const data = readJson(file);
    const now = Date.now();
    const hit = data.entries.find((e) => String(e.text || '').trim().toLowerCase() === text.toLowerCase());
    let entry;
    let deduped = false;
    if (hit) {
      hit.category = category;
      hit.updatedAt = now;
      if (a.source) hit.source = clipText(a.source, 80);
      entry = hit;
      deduped = true;
    } else {
      entry = {
        id: 'mem' + now.toString(36) + Math.random().toString(36).slice(2, 6),
        category, text, createdAt: now, updatedAt: now,
        ...(a.source ? { source: clipText(a.source, 80) } : {}),
      };
      data.entries.push(entry);
    }
    if (data.entries.length > 100) {
      data.entries.sort((x, y) => (Number(y.updatedAt) || 0) - (Number(x.updatedAt) || 0));
      data.entries = data.entries.slice(0, 100);
    }
    data.updatedAt = now;
    data.scope = sc;
    if (sc === 'project') data.projectDir = path.resolve(String(dir));
    writeJson(file, data);
    return { ok: true, scope: sc, deduped, entry, total: data.entries.length, file };
  }

  function remove(scope, dir, id) {
    const sc = scope === 'user' ? 'user' : 'project';
    if (sc === 'project' && !dir) return { ok: false, error: '尚未打开工程' };
    const target = String(id || '').trim();
    if (!target) return { ok: false, error: '缺少要删除的记忆 id（可先 list 查看）' };
    const file = fileFor(sc, dir);
    const data = readJson(file);
    const before = data.entries.length;
    data.entries = data.entries.filter((e) => e.id !== target);
    if (data.entries.length === before) return { ok: false, error: `没有找到记忆 ${target}` };
    data.updatedAt = Date.now();
    writeJson(file, data);
    return { ok: true, scope: sc, removed: target, total: data.entries.length };
  }

  function search(scope, dir, query) {
    const q = String(query || '').trim().toLowerCase();
    const entries = list(scope, dir);
    if (!q) return entries;
    return entries.filter((e) => `${e.category} ${e.text} ${e.id}`.toLowerCase().includes(q));
  }

  function paths(dir) {
    return {
      user: userFile(),
      project: dir ? projectFile(dir) : '',
      legacy: legacyFile(),
    };
  }

  /** 生成系统提示注入块：用户长期记忆（全局）+ 工程长期记忆（仅当前工程） */
  function renderForPrompt(opts) {
    const o = typeof opts === 'string' ? { projectDir: opts } : (opts || {});
    const projectDirPath = o.projectDir || '';
    const userMax = Math.max(100, Number(o.userMax) || 1600);
    const projectMax = Math.max(100, Number(o.projectMax) || 3000);
    const userEntries = list('user');
    const projectEntries = projectDirPath ? list('project', projectDirPath) : [];
    if (!userEntries.length && !projectEntries.length) {
      return '';
    }
    const renderList = (entries, maxChars) => {
      const lines = [];
      let used = 0;
      for (const e of entries) {
        const line = `- [${e.category || 'other'}] ${clipText(e.text, 300)}`;
        if (used + line.length + 1 > maxChars) break;
        lines.push(line);
        used += line.length + 1;
      }
      const more = entries.length > lines.length ? `\n（还有 ${entries.length - lines.length} 条未展示；可用 memory list/search 查看）` : '';
      return `${lines.join('\n')}${more}`;
    };
    const parts = ['【长期记忆（自动加载；与用户本轮明确要求冲突时以用户本轮要求为准）】'];
    if (userEntries.length) {
      parts.push(`◆ 用户长期记忆（全局，跨所有项目；用户偏好/习惯/通用约定）\n${renderList(userEntries, userMax)}`);
    }
    if (projectEntries.length) {
      parts.push(`◆ 工程长期记忆（仅当前工程「${path.basename(projectDirPath)}」；硬件/引脚/构建/踩坑/决策）\n${renderList(projectEntries, projectMax)}`);
    }
    parts.push('说明：发现值得跨会话保留的内容时调用 memory 工具：scope=user 存用户偏好（跨项目生效），scope=project 存当前工程专属事实（不会影响其他工程）；用户说“记住…”时必须保存；不要存 API Key/密码等敏感信息或临时步骤；过时内容可 list/search 后 delete。');
    return parts.join('\n\n');
  }

  return { list, add, remove, search, paths, renderForPrompt, userFile, projectFile };
}

/* 自动加载工程约定文件：GitHub/Git 仓库常见的 AGENTS.md / CLAUDE.md / .cursorrules / Copilot 指令等 */
function loadProjectInstructions(projectDir, opts) {
  if (!projectDir) return { text: '', files: [] };
  const perFile = (opts && opts.perFileMax) || 2500;
  const totalMax = (opts && opts.totalMax) || 6500;
  const candidates = [
    'AGENTS.md', 'CLAUDE.md', '.cursorrules', '.github/copilot-instructions.md', 'ai/contract.md',
  ];
  const extras = [];
  try {
    const ruleDir = path.join(projectDir, '.cursor', 'rules');
    if (fs.existsSync(ruleDir) && fs.statSync(ruleDir).isDirectory()) {
      for (const name of fs.readdirSync(ruleDir).filter((n) => /\.(mdc|md)$/i.test(n)).sort().slice(0, 3)) extras.push(path.join('.cursor', 'rules', name));
    }
  } catch (_e) { /* ignore */ }
  const list = [...candidates, ...extras];
  const parts = [];
  const files = [];
  let used = 0;
  for (const rel of list) {
    const abs = path.join(projectDir, rel);
    try {
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
      const raw = fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, '').trim();
      if (!raw) continue;
      const remaining = totalMax - used;
      if (remaining < 120 && files.length) break;
      const cap = Math.min(perFile, remaining);
      const content = raw.length > cap ? raw.slice(0, cap) + '\n…（已截断）' : raw;
      parts.push(`--- ${rel}${raw.length > cap ? '（截断）' : ''} ---\n${content}`);
      files.push({ file: rel, chars: raw.length, truncated: raw.length > cap });
      used += content.length + rel.length + 12;
    } catch (_e) { /* ignore */ }
  }
  if (!files.length) {
    try {
      const readme = ['README.md', 'readme.md', 'README'].map((n) => path.join(projectDir, n)).find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
      if (readme) {
        const raw = fs.readFileSync(readme, 'utf8').replace(/^\uFEFF/, '').trim();
        if (raw) {
          const content = raw.slice(0, 1200) + (raw.length > 1200 ? '\n…（README 摘要已截断）' : '');
          parts.push(`--- ${path.basename(readme)}（摘要） ---\n${content}`);
          files.push({ file: path.basename(readme), chars: raw.length, truncated: raw.length > 1200 });
        }
      }
    } catch (_e) { /* ignore */ }
  }
  if (!parts.length) return { text: '', files: [] };
  return {
    text: `【工程约定文件（自动加载；项目内的 AGENTS.md/CLAUDE.md 等约定优先遵守）】\n${parts.join('\n\n')}\n说明：以上来自工程文件；若与本轮用户明确要求冲突，以用户本轮要求为准。`,
    files,
  };
}

module.exports = { createMemoryStore, createProjectMemory: createMemoryStore, loadProjectInstructions };
