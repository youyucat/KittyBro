/* 设备租约（P1-4）：以“探针序列号 / 串口号”为资源键，避免多会话/多人抢同一块板。
 * 落点：<工程>/.kittybro/lease.json。租约带 TTL，过期自动释放；
 * 冲突返回 blocked（不是失败），调用方据此提示“设备被占用”。 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const LEASE_REL = path.join('.kittybro', 'lease.json');

function fileOf(dir) { return path.join(dir, LEASE_REL); }

function load(dir) {
  try {
    const raw = fs.readFileSync(fileOf(dir), 'utf8');
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' && obj.leases && typeof obj.leases === 'object' ? obj : { leases: {} };
  } catch (_e) { return { leases: {} }; }
}

function save(dir, obj) {
  const file = fileOf(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function prune(obj) {
  const now = Date.now();
  const out = {};
  for (const [k, v] of Object.entries(obj.leases || {})) {
    if (v && Number(v.expires_at) > now) out[k] = v;
  }
  obj.leases = out;
  return obj;
}

function ownerId(explicit) {
  if (explicit) return String(explicit);
  return `${os.hostname()}#${process.pid}`;
}

/** 查看当前租约（已清理过期项） */
function list(dir) {
  const obj = prune(load(dir));
  return { ok: true, leases: Object.entries(obj.leases).map(([resource, v]) => ({ resource, ...v, remaining_ms: Math.max(0, Number(v.expires_at) - Date.now()) })) };
}

/**
 * 申请租约：同 owner 可重入（刷新 TTL）；其他 owner 未过期则冲突。
 * 返回 {ok:true, resource, expires_at} 或 {ok:false, blocked:true, holder}
 */
function acquire(dir, resource, opts) {
  const o = opts || {};
  const res = String(resource || '').trim();
  if (!res) return { ok: false, error: 'resource 为空' };
  const owner = ownerId(o.owner);
  const ttl = Math.max(1000, Math.min(Number(o.ttl_ms) || 300000, 24 * 3600 * 1000));
  try {
    const obj = prune(load(dir));
    const cur = obj.leases[res];
    if (cur && cur.owner !== owner) {
      return { ok: false, blocked: true, resource: res, holder: cur.owner, expires_at: cur.expires_at, remaining_ms: Math.max(0, Number(cur.expires_at) - Date.now()), error: `设备 ${res} 已被 ${cur.owner} 租用` };
    }
    const expires_at = Date.now() + ttl;
    obj.leases[res] = { owner, acquired_at: (cur && cur.acquired_at) || Date.now(), expires_at, tool: String(o.tool || '') };
    save(dir, obj);
    return { ok: true, resource: res, owner, expires_at };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

/** 释放租约：只有持有者能释放（force=true 时允许强制释放，用于人工恢复） */
function release(dir, resource, opts) {
  const o = opts || {};
  const res = String(resource || '').trim();
  const owner = ownerId(o.owner);
  try {
    const obj = prune(load(dir));
    const cur = obj.leases[res];
    if (!cur) return { ok: true, released: false, reason: '没有该租约' };
    if (cur.owner !== owner && !o.force) return { ok: false, error: `租约属于 ${cur.owner}，不能由 ${owner} 释放` };
    delete obj.leases[res];
    save(dir, obj);
    return { ok: true, released: true, resource: res };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

module.exports = { LEASE_REL, fileOf, list, acquire, release, ownerId };
