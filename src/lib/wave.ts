/* 波形/示波器通用工具：通道配色、数值解析与格式化 */

export const CHANNEL_COLORS = [
  '#0071e3', '#34c759', '#ff9f0a', '#af52de', '#ff375f', '#00a3a3', '#ff6b22', '#5e5ce6',
];

export function colorFor(index: number): string {
  return CHANNEL_COLORS[index % CHANNEL_COLORS.length];
}

/**
 * 从一行文本里解析数值：
 * - 指定 key 时匹配 `key=123` / `key: 123` / `key 123`
 * - 否则提取所有数字，按 index 取第 N 个（默认第 0 个）
 */
export function extractNumber(text: string, key?: string, index?: number): number | null {
  const s = String(text || '');
  if (!s) return null;
  if (key && key.trim()) {
    const k = key.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:^|[^A-Za-z0-9_])${k}\\s*[=:]?\\s*([-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?)`, 'i');
    const m = s.match(re);
    if (m) {
      const v = Number(m[1]);
      if (Number.isFinite(v)) return v;
    }
    return null;
  }
  const nums = s.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  if (!nums || !nums.length) return null;
  const i = Math.max(0, Math.min(Number(index) || 0, nums.length - 1));
  const v = Number(nums[i]);
  return Number.isFinite(v) ? v : null;
}

export function fmtValue(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a === 0) return '0';
  if (a >= 100000 || a < 0.001) return v.toExponential(2);
  if (Math.abs(v - Math.round(v)) < 1e-9) return String(Math.round(v));
  if (a >= 100) return v.toFixed(1);
  if (a >= 1) return v.toFixed(2);
  return v.toFixed(3);
}

export function fmtByteCount(n: number | undefined): string {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / 1024 / 1024).toFixed(2)} MB`;
}

export function hexToBytes(text: string): { ok: boolean; bytes?: Uint8Array; error?: string } {
  const cleaned = String(text || '').replace(/0x/gi, '').replace(/[^0-9a-fA-F]/g, '');
  if (!cleaned || cleaned.length % 2 !== 0) return { ok: false, error: 'HEX 格式需为偶数个十六进制字符，如 AA 55 01 0D 0A' };
  const out = new Uint8Array(cleaned.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
  return { ok: true, bytes: out };
}

export function bytesToHex(bytes: Uint8Array | number[]): string {
  return Array.from(bytes).map((b) => Number(b).toString(16).toUpperCase().padStart(2, '0')).join(' ');
}
