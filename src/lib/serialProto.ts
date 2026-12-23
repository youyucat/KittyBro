/* 串口协议解析（参考 VOFA+ 的 FireWater / JustFloat 协议，真实字节流解析，无演示数据） */

const JUSTFLOAT_TAIL = [0x00, 0x00, 0x80, 0x7f];

/** 小端 float32 数组 + 帧尾 00 00 80 7F（0x7F800000）；返回解析出的多通道帧与残留字节 */
export function feedJustFloat(carry: Uint8Array, chunk: Uint8Array): { frames: number[][]; rest: Uint8Array } {
  const buf = new Uint8Array(carry.length + chunk.length);
  buf.set(carry, 0);
  buf.set(chunk, carry.length);
  const frames: number[][] = [];
  let start = 0;
  for (let i = 0; i + 4 <= buf.length; i++) {
    if (buf[i] !== JUSTFLOAT_TAIL[0] || buf[i + 1] !== JUSTFLOAT_TAIL[1] || buf[i + 2] !== JUSTFLOAT_TAIL[2] || buf[i + 3] !== JUSTFLOAT_TAIL[3]) continue;
    const len = i - start;
    if (len >= 4 && len % 4 === 0 && len <= 4 * 64) {
      const view = new DataView(buf.buffer, buf.byteOffset + start, len);
      const vals: number[] = [];
      let valid = true;
      for (let off = 0; off < len; off += 4) {
        const v = view.getFloat32(off, true);
        if (!Number.isFinite(v)) { valid = false; break; }
        vals.push(v);
      }
      if (valid && vals.length) frames.push(vals);
    }
    // 无论前面是否合法都跳过帧尾，继续寻找下一帧
    start = i + 4;
    i = start - 1;
  }
  let rest = buf.slice(start);
  // 长时间没有帧尾时避免缓冲无限增长：只保留最后 64KB
  if (rest.length > 64 * 1024) rest = rest.slice(rest.length - 64 * 1024);
  return { frames, rest };
}

/** FireWater：CSV 风格文本流，换行分帧，可选 "any:ch0,ch1,..." 前缀 */
export function feedFireWater(carry: string, chunk: string): { frames: number[][]; rest: string } {
  let text = carry + chunk;
  if (text.length > 256 * 1024) text = text.slice(-64 * 1024);
  const parts = text.split(/\r?\n/);
  const rest = parts.pop() || '';
  const frames: number[][] = [];
  for (const raw of parts) {
    let line = raw.trim();
    if (!line) continue;
    if (/^image\s*:/i.test(line)) continue;
    // 去掉 "channels:" / "samples:" 等前缀（前缀中不含数字和逗号）
    line = line.replace(/^[^\d,.;+\-\s]+[:：]\s*/, '');
    const tokens = line.split(/[,;\s]+/).filter(Boolean);
    if (!tokens.length) continue;
    const vals: number[] = [];
    let valid = true;
    for (const t of tokens) {
      const v = Number(t);
      if (!Number.isFinite(v)) { valid = false; break; }
      vals.push(v);
    }
    if (valid && vals.length) frames.push(vals);
  }
  return { frames, rest };
}

/** 原始字节十六进制转储（offset + 16 字节/行 + ASCII） */
export function hexDump(bytes: Uint8Array, baseOffset = 0): { offset: string; hex: string; ascii: string }[] {
  const out: { offset: string; hex: string; ascii: string }[] = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const row = bytes.subarray(i, Math.min(i + 16, bytes.length));
    const hex = Array.from(row).map((b) => b.toString(16).padStart(2, '0')).join(' ');
    const ascii = Array.from(row).map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.')).join('');
    out.push({ offset: (baseOffset + i).toString(16).padStart(6, '0'), hex, ascii });
  }
  return out;
}

/** Modbus CRC16（多项式 0xA001，低字节在前由调用方决定） */
export function crc16Modbus(bytes: Uint8Array): number {
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let j = 0; j < 8; j++) crc = (crc & 1) ? ((crc >> 1) ^ 0xa001) : (crc >> 1);
  }
  return crc & 0xffff;
}

export function xor8(bytes: Uint8Array): number {
  let x = 0;
  for (let i = 0; i < bytes.length; i++) x ^= bytes[i];
  return x & 0xff;
}

export function base64ToBytes(b64: string): Uint8Array {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch (_e) { return new Uint8Array(0); }
}
