/* 代码修改与终端工具：edit_file / write_file / restore_backup / run_command。
 * 对标顶级 Agent 的编辑闭环：精确匹配替换、统一 diff 预览、自动备份与恢复、命令执行（审批 + 危险命令拦截）。 */
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { lineDiff } = require('./diff.cjs');

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_WRITE_BYTES = 512 * 1024;
const DANGEROUS_CMD = [
  /\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+(\/|~|\$HOME|[A-Za-z]:\\)/i,
  /\b(mkfs(\.\w+)?|fdisk|parted|diskpart)\b/i,
  /\bdd\s+[^\n]*\bof=\/dev\//i,
  /\b(shutdown|reboot|poweroff|halt)\b/i,
  /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
  /\bdel\s+\/[sqf]+\s+[A-Za-z]:\\/i,
  /\brd\s+\/s\s+\/q\s+[A-Za-z]:\\/i,
  /\bformat\s+[A-Za-z]:/i,
  /\breg\s+delete\s+HK(LM|CU)\b/i,
  /\bbcdedit\b/i,
  /\bgit\s+push\s+[^\n]*--force\b/i,
];

function clampInt(v, lo, hi, dflt) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(Math.max(Math.round(n), lo), hi);
}
function short(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}
function truncateOutput(s, max) {
  const text = String(s == null ? '' : s);
  if (text.length <= max) return { text, truncated: false };
  const head = Math.floor(max * 0.35);
  const tail = max - head;
  return { text: text.slice(0, head) + `\n…（已省略 ${text.length - head - tail} 字符）…\n` + text.slice(-tail), truncated: true };
}
function normEol(s, eol) {
  return String(s == null ? '' : s).replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n/g, eol);
}

function createCodingTools(deps) {
  const { getProject, getUserDataPath } = deps;

  function requireProject() {
    const p = getProject();
    if (!p) throw new Error('还没有打开工程：请让用户在界面左侧点击「打开工程」选择嵌入式项目目录，然后重试。');
    return p;
  }
  function resolveInside(baseDir, rel) {
    const raw = String(rel || '').trim();
    if (!raw) throw new Error('缺少文件路径 path');
    const abs = path.resolve(baseDir, raw);
    const base = path.resolve(baseDir);
    const norm = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
    if (norm(abs) !== norm(base) && !norm(abs).startsWith(norm(base) + path.sep)) {
      throw new Error(`路径超出当前工程目录：${raw}`);
    }
    return abs;
  }
  function relOf(projectDir, abs) { return path.relative(projectDir, abs).replace(/\\/g, '/'); }

  /* ------------------------------ 备份管理 ------------------------------ */
  function backupRoot() { return path.join(getUserDataPath(), 'edit-backups'); }
  function indexPath() { return path.join(backupRoot(), 'index.json'); }
  function readIndex() {
    try {
      const raw = JSON.parse(fs.readFileSync(indexPath(), 'utf8'));
      return Array.isArray(raw) ? raw : [];
    } catch (_e) { return []; }
  }
  function writeIndex(list) {
    try {
      fs.mkdirSync(backupRoot(), { recursive: true });
      fs.writeFileSync(indexPath(), JSON.stringify(list, null, 2), 'utf8');
    } catch (_e) { /* ignore */ }
  }
  function makeBackup(projectDir, rel, abs) {
    let text;
    try { text = fs.readFileSync(abs, 'utf8'); } catch (_e) { return null; }
    const id = 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    try {
      fs.mkdirSync(backupRoot(), { recursive: true });
      fs.writeFileSync(path.join(backupRoot(), `${id}.bak`), text, 'utf8');
    } catch (_e) { return null; }
    const list = readIndex();
    list.unshift({ id, ts: Date.now(), path: rel, projectDir, bytes: Buffer.byteLength(text, 'utf8') });
    while (list.length > 60) {
      const old = list.pop();
      try { fs.unlinkSync(path.join(backupRoot(), `${old.id}.bak`)); } catch (_e) { /* ignore */ }
    }
    writeIndex(list);
    return id;
  }
  function readBackupText(id) {
    try { return fs.readFileSync(path.join(backupRoot(), `${id}.bak`), 'utf8'); } catch (_e) { return null; }
  }

  const defs = [
    {
      name: 'edit_file',
      description: '精确编辑工程内文本文件：用 old_string 精确匹配并替换为 new_string（默认要求唯一匹配，可 replace_all）。返回统一 diff 与增删行数，并自动备份可恢复；dry_run=true 只预览不写入。写操作属高风险，安全模式下需界面批准。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对工程根目录的文件路径' },
          old_string: { type: 'string', description: '要替换的原文（需与文件内容精确一致，含缩进与换行）' },
          new_string: { type: 'string', description: '替换后的文本' },
          replace_all: { type: 'boolean', description: '替换全部匹配，默认 false（多处匹配时报错以防误改）' },
          expected_replacements: { type: 'number', description: '期望替换次数（可选，用于校验）' },
          dry_run: { type: 'boolean', description: '只返回 diff 预览，不写入文件，默认 false' },
        },
        required: ['path', 'old_string', 'new_string'],
      },
      risk: 'high',
      handler: async (a) => {
        const p = requireProject();
        const abs = resolveInside(p.dir, a.path);
        const rel = relOf(p.dir, abs);
        if (!fs.existsSync(abs)) throw new Error(`文件不存在：${rel}（新建文件请用 write_file）`);
        const st = fs.statSync(abs);
        if (!st.isFile()) throw new Error(`不是文件：${rel}`);
        if (st.size > MAX_FILE_BYTES) throw new Error(`文件过大（${Math.round(st.size / 1024)}KB），不支持 edit_file`);
        const original = fs.readFileSync(abs, 'utf8');
        if (original.indexOf('\u0000') >= 0) throw new Error('二进制文件不支持 edit_file');
        if (String(a.old_string) === '') throw new Error('old_string 不能为空');
        if (a.old_string === a.new_string) return { ok: true, path: rel, replacements: 0, note: '新旧文本相同，未修改。' };
        const eol = original.includes('\r\n') ? '\r\n' : '\n';
        const oldN = normEol(a.old_string, eol);
        const newN = normEol(a.new_string, eol);
        const parts = original.split(oldN);
        const count = parts.length - 1;
        if (count === 0) {
          return {
            ok: false, path: rel, error: 'old_string 未匹配到任何内容',
            hint: '请先用 read_file 核对当前文件精确内容（缩进/空白/行尾），并截取足够上下文保证唯一匹配。',
          };
        }
        if (a.expected_replacements !== undefined && Number(a.expected_replacements) !== count) {
          return { ok: false, path: rel, error: `匹配到 ${count} 处，与 expected_replacements=${a.expected_replacements} 不符，未修改。`, hint: '补充更多上下文或调整期望次数。' };
        }
        if (count > 1 && !a.replace_all) {
          return { ok: false, path: rel, error: `old_string 匹配到 ${count} 处，未修改（避免误改）`, hint: '提供更多上下文使匹配唯一，或设置 replace_all=true。' };
        }
        const next = a.replace_all ? parts.join(newN) : original.replace(oldN, () => newN);
        const d = lineDiff(rel, original, next);
        if (a.dry_run) {
          return { ok: true, path: rel, dry_run: true, replacements: count, diff_summary: { added: d.added, removed: d.removed }, diff: d.diff, note: '仅预览，尚未写入。' };
        }
        const backupId = makeBackup(p.dir, rel, abs);
        fs.writeFileSync(abs, next, 'utf8');
        return {
          ok: true, path: rel, replacements: count,
          bytes_before: st.size, bytes_after: Buffer.byteLength(next, 'utf8'),
          diff_summary: { added: d.added, removed: d.removed }, diff: d.diff,
          backup_id: backupId,
          next: ['重新运行 diagnose_build 验证编译', '必要时运行 analyze_memory / static_check / config_audit'],
        };
      },
    },
    {
      name: 'write_file',
      description: '在工程内新建或整文件写入文本（支持 mode=create/overwrite/append；覆盖已有文件必须显式指定 mode=overwrite/append）。返回 diff 与备份 ID。写操作属高风险，安全模式下需界面批准。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对工程根目录的文件路径（父目录自动创建）' },
          content: { type: 'string', description: '写入内容（UTF-8 文本）' },
          mode: { type: 'string', enum: ['create', 'overwrite', 'append'], description: 'create=仅新建；overwrite=覆盖；append=追加；文件已存在时必填' },
          dry_run: { type: 'boolean', description: '只返回预览，不写入，默认 false' },
        },
        required: ['path', 'content'],
      },
      risk: 'high',
      handler: async (a) => {
        const p = requireProject();
        const abs = resolveInside(p.dir, a.path);
        const rel = relOf(p.dir, abs);
        const content = String(a.content == null ? '' : a.content);
        if (Buffer.byteLength(content, 'utf8') > MAX_WRITE_BYTES) throw new Error(`写入内容过大（>${Math.round(MAX_WRITE_BYTES / 1024)}KB）`);
        const exists = fs.existsSync(abs);
        if (exists && !fs.statSync(abs).isFile()) throw new Error(`目标不是文件：${rel}`);
        const mode = a.mode || (exists ? '' : 'create');
        if (!mode) {
          return { ok: false, path: rel, error: '文件已存在，需要显式指定 mode=overwrite 或 mode=append。', hint: '确认要覆盖/追加后再调用。' };
        }
        if (!['create', 'overwrite', 'append'].includes(mode)) throw new Error('mode 只能是 create / overwrite / append');
        if (mode === 'create' && exists) return { ok: false, path: rel, error: '文件已存在（mode=create 不覆盖）', hint: '改用 mode=overwrite 或 edit_file。' };
        if ((mode === 'overwrite' || mode === 'append') && !exists) return { ok: false, path: rel, error: '文件不存在（mode=overwrite/append 要求已存在）', hint: '新建请用 mode=create 或不传 mode。' };
        const original = exists ? fs.readFileSync(abs, 'utf8') : '';
        if (exists && original.indexOf('\u0000') >= 0) throw new Error('二进制文件不支持 write_file');
        const next = mode === 'append' ? original + content : content;
        const d = lineDiff(rel, original, next);
        if (a.dry_run) {
          return { ok: true, path: rel, mode, dry_run: true, diff_summary: { added: d.added, removed: d.removed }, diff: d.diff, note: '仅预览，尚未写入。' };
        }
        const backupId = exists ? makeBackup(p.dir, rel, abs) : null;
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, next, 'utf8');
        return {
          ok: true, path: rel, mode, bytes: Buffer.byteLength(next, 'utf8'),
          diff_summary: { added: d.added, removed: d.removed }, diff: d.diff, backup_id: backupId,
        };
      },
    },
    {
      name: 'restore_backup',
      description: '列出或恢复 edit_file/write_file 生成的自动备份。不带 id 时只列出最近备份（只读）；带 id 时把对应文件恢复为备份内容（会先备份当前内容，属写操作需批准）。',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '备份 ID；省略则列出最近 15 条备份' },
          limit: { type: 'number', description: '列出条数（无 id 时）默认 15，最大 50' },
        },
      },
      risk: 'high',
      handler: async (a) => {
        const p = requireProject();
        if (!a || !a.id) {
          const limit = clampInt(a && a.limit, 1, 50, 15);
          const list = readIndex().filter((x) => !x.projectDir || path.resolve(x.projectDir) === path.resolve(p.dir)).slice(0, limit)
            .map((x) => ({ id: x.id, path: x.path, ts: x.ts, bytes: x.bytes }));
          return { backups: list, total: readIndex().length, hint: '把 id 传给 restore_backup 即可恢复对应文件。' };
        }
        const id = String(a.id);
        const entry = readIndex().find((x) => x.id === id);
        if (!entry) return { ok: false, error: `没有找到备份 ${id}（用 restore_backup 不带参数查看列表）。` };
        if (entry.projectDir && path.resolve(entry.projectDir) !== path.resolve(p.dir)) {
          return { ok: false, error: '该备份属于另一个工程，拒绝恢复。' };
        }
        const abs = resolveInside(p.dir, entry.path);
        const backupText = readBackupText(id);
        if (backupText === null) return { ok: false, error: `备份文件已丢失：${id}` };
        const rel = relOf(p.dir, abs);
        const original = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
        const newBackupId = fs.existsSync(abs) ? makeBackup(p.dir, rel, abs) : null;
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, backupText, 'utf8');
        const d = lineDiff(rel, original, backupText);
        return {
          ok: true, restored_from: id, path: rel, backup_id: newBackupId,
          diff_summary: { added: d.added, removed: d.removed }, diff: d.diff,
          note: '已恢复为备份内容；当前内容已另存为新的 backup_id。',
        };
      },
    },
    {
      name: 'run_command',
      description: '在工程目录执行一条 shell 命令并返回退出码与输出（默认 15s 超时，可设 cwd/timeout_ms），异步执行不阻塞界面。仅用于运行构建/工具链脚本、git、版本查询或必须的终端命令；查看/搜索源码、配置、文档（type/findstr/Select-String/Get-Content/dir/head/cat）请改用 read_file / search_text / list_dir / code_map，它们更快且不会污染上下文。高风险（安全模式需界面批准），危险破坏性命令会被拦截。长输出会截断并保留首尾。',
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string', description: '要执行的命令行（在工程目录下以 shell 运行）' },
          cwd: { type: 'string', description: '工作目录（相对工程根，默认 "."）' },
          timeout_ms: { type: 'number', description: '超时毫秒 1000~120000，默认 15000' },
        },
        required: ['command'],
      },
      risk: 'high',
      handler: async (a) => {
        const p = requireProject();
        const command = String((a && a.command) || '').trim();
        if (!command) throw new Error('缺少 command');
        if (command.length > 4000) throw new Error('命令过长');
        for (const re of DANGEROUS_CMD) {
          if (re.test(command)) return { ok: false, blocked: true, error: `命令被安全策略拦截（可能破坏系统/磁盘/固件分区）：${short(command, 120)}`, hint: '如确需执行，请由用户在终端手动执行。' };
        }
        const cwdAbs = resolveInside(p.dir, (a && a.cwd) || '.');
        if (!fs.existsSync(cwdAbs)) throw new Error(`工作目录不存在：${a.cwd}`);
        const timeoutMs = clampInt(a && a.timeout_ms, 1000, 120000, 15000);
        const started = Date.now();
        // 使用异步 spawn（不再 spawnSync）：命令运行期间主进程仍可处理界面滚动/输入/网络请求
        return await new Promise((resolve) => {
          let child;
          try {
            child = spawn(command, { cwd: cwdAbs, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PYTHONUNBUFFERED: '1' } });
          } catch (e) {
            resolve({ ok: false, error: String(e && e.message ? e.message : e), duration_ms: Date.now() - started });
            return;
          }
          const CAP = 512 * 1024;
          let stdout = '';
          let stderr = '';
          let stdoutCut = false;
          let stderrCut = false;
          let timedOut = false;
          let settled = false;
          let spawnErr = null;
          const append = (chunk, which) => {
            const s = String(chunk || '');
            if (which === 'out') {
              if (stdout.length >= CAP) { stdoutCut = true; return; }
              stdout += s.slice(0, CAP - stdout.length);
              if (stdout.length >= CAP) stdoutCut = true;
            } else {
              if (stderr.length >= CAP) { stderrCut = true; return; }
              stderr += s.slice(0, CAP - stderr.length);
              if (stderr.length >= CAP) stderrCut = true;
            }
          };
          child.stdout.on('data', (d) => append(d, 'out'));
          child.stderr.on('data', (d) => append(d, 'err'));
          const killTree = () => {
            try {
              if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 8000 });
              else child.kill('SIGKILL');
            } catch (_e) { try { child.kill(); } catch (_e2) { /* ignore */ } }
          };
          const timer = setTimeout(() => { timedOut = true; killTree(); }, timeoutMs);
          const finish = (code, signal) => {
            if (settled) return; settled = true;
            clearTimeout(timer);
            const outT = truncateOutput(stdout, 6000);
            const errT = truncateOutput(stderr, 4000);
            resolve({
              ok: code === 0 && !timedOut,
              exitCode: code,
              timedOut,
              duration_ms: Date.now() - started,
              cwd: relOf(p.dir, cwdAbs) || '.',
              stdout: outT.text,
              stderr: errT.text,
              truncated: outT.truncated || errT.truncated || stdoutCut || stderrCut,
              ...(signal ? { signal } : {}),
              ...(spawnErr ? { spawn_error: spawnErr } : {}),
            });
          };
          child.on('error', (e) => { spawnErr = String(e && e.message ? e.message : e); finish(null, null); });
          child.on('close', (code, signal) => finish(code, signal));
        });
      },
    },
  ];
  return defs;
}

function approvalSummaryForCoding(name, args) {
  const a = args || {};
  if (name === 'edit_file') {
    const d = lineDiff(String(a.path || ''), String(a.old_string || ''), String(a.new_string || ''));
    return `编辑 ${a.path}（+${d.added} -${d.removed} 行）："${short(a.old_string, 70)}" → "${short(a.new_string, 70)}"`;
  }
  if (name === 'write_file') {
    return `写入 ${a.path}（mode=${a.mode || 'auto'}，${Buffer.byteLength(String(a.content || ''), 'utf8')} 字节）`;
  }
  if (name === 'restore_backup') return `恢复备份 ${a.id}`;
  if (name === 'run_command') return `执行命令（${a.cwd || '工程根'}）：${short(a.command, 180)}`;
  if (name === 'flash_firmware') return `烧录固件到真实芯片（高风险）：method=${a.method || 'auto'} ${a.port ? 'port=' + a.port : ''} ${a.file || ''}`;
  if (name === 'toolchain_doctor' && a.apply) return `应用推荐构建命令到当前工程配置`;
  return `${name} ${short(JSON.stringify(a), 200)}`;
}

module.exports = { createCodingTools, approvalSummaryForCoding, DANGEROUS_CMD };
