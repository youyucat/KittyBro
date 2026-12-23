/* 仪器工具（P2-1）：instrument_list / instrument_capture / protocol_decode / power_measure。
 * 闭环定义：采集/导入 → 归一化落盘（.kittybro/captures）→ 解码或功耗积分 → 结果带证据 id。
 * 没有仪器时：可导入 Saleae/DSLogic CSV 或直接给 hex/边沿；什么数据都没有则返回 blocked。 */
const fs = require('fs');
const path = require('path');
const decode = require('./instruments/decode.cjs');
const backends = require('./instruments/backends.cjs');

const CAP_DIR = path.join('.kittybro', 'captures');

function createInstrumentTools(deps) {
  const { getProject, serial } = deps;

  function requireProject() {
    const p = getProject ? getProject() : null;
    if (!p || !p.dir) throw new Error('尚未打开工程');
    return p;
  }
  function capDir(p) { return path.join(p.dir, CAP_DIR); }
  function newId(prefix) { return `${prefix}-${new Date().toISOString().replace(/[:.]/g, '-')}-${Math.random().toString(36).slice(2, 6)}`; }

  function saveCapture(p, rec) {
    const id = rec.id || newId(rec.kind || 'cap');
    const file = path.join(capDir(p), `${id}.json`);
    const out = { ...rec, id, created_at: new Date().toISOString() };
    try {
      fs.mkdirSync(capDir(p), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(out), 'utf8');
      return { id, file };
    } catch (e) {
      return { error: String(e && e.message ? e.message : e) };
    }
  }
  function loadCapture(p, id) {
    const file = path.join(capDir(p), `${String(id || '').replace(/[^\w.-]/g, '')}.json`);
    if (!fs.existsSync(file)) return { ok: false, error: `capture 不存在：${id}` };
    try { return { ok: true, capture: JSON.parse(fs.readFileSync(file, 'utf8')), file }; } catch (e) { return { ok: false, error: String(e && e.message ? e.message : e) }; }
  }
  function resolvePath(p, rel) {
    if (!rel) return '';
    const abs = path.resolve(p.dir, String(rel));
    const base = path.resolve(p.dir);
    if (abs !== base && !abs.startsWith(base + path.sep)) throw new Error(`路径超出工程目录：${rel}`);
    return abs;
  }
  function hexToBytes(hex) {
    const clean = String(hex || '').replace(/0x/gi, '').replace(/[^0-9a-fA-F]/g, '');
    const out = [];
    for (let i = 0; i + 1 < clean.length; i += 2) out.push(parseInt(clean.slice(i, i + 2), 16));
    return out;
  }
  function capArray(arr, max) { return Array.isArray(arr) ? arr.slice(0, max) : []; }

  function readCsvFile(p, rel, maxBytes) {
    const abs = resolvePath(p, rel);
    if (!abs || !fs.existsSync(abs)) return { ok: false, error: `文件不存在：${rel}` };
    const st = fs.statSync(abs);
    const cap = Math.max(1024, Number(maxBytes) || 8 * 1024 * 1024);
    if (st.size > cap) return { ok: false, error: `文件过大（${st.size} 字节），超过 ${cap} 字节上限` };
    return { ok: true, file: abs, text: fs.readFileSync(abs, 'utf8') };
  }

  /** 从参数里拿到“逻辑通道边沿”：capture id / CSV / 内联 edges */
  function resolveLogic(p, a) {
    const o = a || {};
    if (o.capture_id) {
      const r = loadCapture(p, o.capture_id);
      if (!r.ok) return r;
      const c = r.capture;
      if (c.channels) return { ok: true, channels: c.channels, source: `capture:${c.id}` };
      return { ok: false, error: '该 capture 不含逻辑通道边沿（可能是串口/功耗 capture）' };
    }
    if (o.file) {
      const f = readCsvFile(p, o.file);
      if (!f.ok) return f;
      const parsed = decode.parseLogicCsv(f.text);
      if (!parsed.ok) return parsed;
      return { ok: true, channels: parsed.channels, names: parsed.names, rows: parsed.rows, source: `file:${o.file}`, time_unit_s: parsed.time_unit_s };
    }
    if (o.edges && typeof o.edges === 'object') return { ok: true, channels: o.edges, source: 'inline:edges' };
    return { ok: false, error: '缺少逻辑数据：传 capture_id、file（CSV）或 edges' };
  }

  function mapChannels(channels, mapping, names) {
    const m = mapping && typeof mapping === 'object' ? mapping : {};
    const out = {};
    for (const n of names) {
      const src = m[n] === undefined ? Object.keys(channels)[names.indexOf(n)] : m[n];
      out[n] = channels[src] || [];
    }
    return out;
  }

  const defs = [
    {
      name: 'instrument_list',
      description: '列出本机可用的仪器后端（逻辑分析仪 sigrok-cli/DSView/Saleae、功耗 Joulescope/PPK2/Otii）与 CSV 导入能力。没有安装任何后端时也能用 file 导入 Saleae/DSLogic 导出的 CSV；串口信号可直接从已打开的串口取字节。',
      group: 'instrument',
      readonly: true,
      risk: 'low',
      inputSchema: { type: 'object', properties: {} },
      handler: async () => {
        const p = requireProject();
        return {
          ok: true,
          backends: backends.detect(),
          capture_dir: CAP_DIR.replace(/\\/g, '/'),
          serial: serial && serial.state ? serial.state() : null,
          import_support: ['Saleae/DSLogic 逻辑 CSV（Time, Channel N）', '功耗 CSV（Time, Current [A/mA/uA], Voltage [V/mV]）', '串口原始字节（hex）'],
          note: '没有仪器后端不是错误：用 instrument_capture {file} 导入 CSV 即可完成解码/功耗闭环。',
        };
      },
    },
    {
      name: 'instrument_capture',
      description: '采集或导入仪器数据并落盘为 capture（供 protocol_decode / power_measure 使用）。source=serial 从已打开串口抓一段原始字节；source=logic 导入逻辑 CSV 或执行采集命令；source=power 导入功耗 CSV 或执行采集命令。无数据/无仪器时返回 blocked，不伪造。',
      group: 'instrument',
      readonly: false,
      risk: 'medium',
      cost: 'medium',
      inputSchema: {
        type: 'object',
        properties: {
          source: { type: 'string', enum: ['serial', 'logic', 'power'], description: '数据来源' },
          file: { type: 'string', description: '工程内 CSV 相对路径（导入）' },
          command: { type: 'string', description: '采集命令（可含 {out} 占位符），属于本机执行，需审批' },
          backend: { type: 'string', description: '使用 instrument_list 里的后端模板（需同时给 out/参数）' },
          duration_ms: { type: 'number', description: 'serial 抓取时长，默认 300ms，上限 10000' },
          channels: { type: 'string', description: 'sigrok 通道参数，如 D0,D1（默认 D0,D1）' },
          samples: { type: 'string', description: 'sigrok 采样数，如 1M（默认 200k）' },
          timeout_ms: { type: 'number', description: '采集命令超时，默认 60000ms' },
        },
        required: ['source'],
      },
      handler: async (a) => {
        const p = requireProject();
        const o = a || {};
        const src = String(o.source || '');
        if (src === 'serial') {
          if (!serial || !serial.state || !serial.state().open) return { ok: false, status: 'blocked', error: '串口未打开：先 serial_open', hint: '串口抓字节只对 UART 文本/字节流有效；总线协议需要逻辑分析仪 CSV。' };
          const mark = Date.now();
          const wait = Math.min(Math.max(Number(o.duration_ms) || 300, 20), 10000);
          await new Promise((r) => setTimeout(r, wait));
          const b = serial.bytesSince(mark);
          const bytes = hexToBytes(b.hex);
          const rec = { kind: 'uart', source: 'serial', bytes: capArray(bytes, 65536), meta: { port: serial.state().path, baud: serial.state().baud, duration_ms: wait } };
          const saved = saveCapture(p, rec);
          return { ok: true, capture_id: saved.id, kind: 'uart', bytes: bytes.length, source: 'serial', file: saved.file ? path.relative(p.dir, saved.file).replace(/\\/g, '/') : '', next: '用 protocol_decode {protocol:"uart", capture_id} 切帧。' };
        }
        if (src !== 'logic' && src !== 'power') return { ok: false, error: 'source 需为 serial / logic / power' };
        // 1) 文件导入
        if (o.file) {
          const f = readCsvFile(p, o.file);
          if (!f.ok) return f;
          if (src === 'logic') {
            const parsed = decode.parseLogicCsv(f.text);
            if (!parsed.ok) return { ok: false, ...parsed };
            const channels = {};
            for (const n of parsed.names) channels[n] = capArray(parsed.channels[n], 20000);
            const saved = saveCapture(p, { kind: 'logic', source: `file:${o.file}`, channels, meta: { rows: parsed.rows, time_unit_s: parsed.time_unit_s } });
            return { ok: true, capture_id: saved.id, kind: 'logic', channels: Object.fromEntries(Object.entries(channels).map(([k, v]) => [k, v.length])), rows: parsed.rows, file: saved.file ? path.relative(p.dir, saved.file).replace(/\\/g, '/') : '' };
          }
          const parsed = decode.parsePowerCsv(f.text);
          if (!parsed.ok) return { ok: false, ...parsed };
          const samples = capArray(parsed.samples, 50000);
          const saved = saveCapture(p, { kind: 'power', source: `file:${o.file}`, samples, meta: { columns: parsed.columns } });
          return { ok: true, capture_id: saved.id, kind: 'power', samples: samples.length, columns: parsed.columns, file: saved.file ? path.relative(p.dir, saved.file).replace(/\\/g, '/') : '' };
        }
        // 2) 采集命令
        const backend = o.backend ? backends.detect().find((b) => b.name === String(o.backend)) : null;
        const outFile = path.join(capDir(p), `${newId(src)}.csv`);
        const r = backends.runCapture({
          command: o.command,
          template: backend && backend.template,
          vars: { channels: o.channels || 'D0,D1', samples: o.samples || '200k' },
          outFile,
          cwd: p.dir,
          timeout_ms: o.timeout_ms,
        });
        if (!r.ok) {
          return {
            ok: false, status: 'blocked',
            error: r.error || '采集失败', command: r.command, stderr_tail: r.stderr_tail,
            hint: '检查仪器是否连接、CLI 参数是否正确；或直接用 file 导入厂商软件导出的 CSV。',
            backends: backends.detect().filter((b) => b.available).map((b) => b.name),
          };
        }
        const text = fs.readFileSync(outFile, 'utf8');
        if (src === 'logic') {
          const parsed = decode.parseLogicCsv(text);
          if (!parsed.ok) return { ok: false, error: parsed.error, file: path.relative(p.dir, outFile).replace(/\\/g, '/') };
          const saved = saveCapture(p, { kind: 'logic', source: `command:${r.command}`, channels: parsed.channels, meta: { rows: parsed.rows } });
          return { ok: true, capture_id: saved.id, kind: 'logic', channels: Object.fromEntries(Object.entries(parsed.channels).map(([k, v]) => [k, v.length])), command: r.command };
        }
        const parsed = decode.parsePowerCsv(text);
        if (!parsed.ok) return { ok: false, error: parsed.error, file: path.relative(p.dir, outFile).replace(/\\/g, '/') };
        const saved = saveCapture(p, { kind: 'power', source: `command:${r.command}`, samples: capArray(parsed.samples, 50000), meta: { columns: parsed.columns } });
        return { ok: true, capture_id: saved.id, kind: 'power', samples: parsed.samples.length, command: r.command };
      },
    },
    {
      name: 'protocol_decode',
      description: '解码 I2C / SPI / UART：I2C/SPI 需要逻辑通道边沿（capture_id 或 CSV），UART 可用串口 capture 的字节或 hex。返回带时间戳的消息/帧与统计；解析不出会明确说明原因与检查项，不猜内容。',
      group: 'instrument',
      readonly: true,
      risk: 'low',
      cost: 'medium',
      inputSchema: {
        type: 'object',
        properties: {
          protocol: { type: 'string', enum: ['i2c', 'spi', 'uart'], description: '协议' },
          capture_id: { type: 'string', description: 'instrument_capture 返回的 id' },
          file: { type: 'string', description: '工程内逻辑 CSV 相对路径' },
          edges: { type: 'object', description: '内联边沿：{"scl":[{"t":0,"v":1}],"sda":[...]}' },
          hex: { type: 'string', description: 'UART 字节（HEX），如 "48 65 6C 6C 6F 0A"' },
          channels: { type: 'object', description: 'CSV 通道映射：{"scl":"Channel 0","sda":"Channel 1","sclk":"Channel 0","mosi":"Channel 1","miso":"Channel 2","cs":"Channel 3","rx":"Channel 0"}' },
          cpol: { type: 'number', description: 'SPI CPOL 0/1' },
          cpha: { type: 'number', description: 'SPI CPHA 0/1' },
          bit_order: { type: 'string', enum: ['msb', 'lsb'], description: 'SPI 位序，默认 msb' },
          bits: { type: 'number', description: 'SPI 字长，默认 8' },
          baud: { type: 'number', description: 'UART 从逻辑边沿解码时的波特率' },
          terminator: { type: 'number', description: 'UART 字节流切帧分隔符（十进制），默认 10（LF）' },
          max_frames: { type: 'number', description: '最多输出多少帧/消息，默认 64' },
        },
        required: ['protocol'],
      },
      handler: async (a) => {
        const p = requireProject();
        const o = a || {};
        const proto = String(o.protocol || '');
        let capId = o.capture_id || '';
        let result;
        if (proto === 'uart') {
          let bytes = null;
          if (o.hex) bytes = hexToBytes(o.hex);
          else if (capId) {
            const r = loadCapture(p, capId);
            if (!r.ok) return r;
            if (Array.isArray(r.capture.bytes)) bytes = r.capture.bytes;
            if (r.capture.kind === 'logic' && o.baud) {
              return { ok: true, protocol: 'uart', source: `capture:${capId}`, ...decode.decodeUartEdges(mapChannels(r.capture.channels, o.channels, ['rx']), { ...o, baud: o.baud }) };
            }
          } else if (o.file) {
            const f = readCsvFile(p, o.file);
            if (!f.ok) return f;
            if (o.baud) {
              const parsed = decode.parseLogicCsv(f.text);
              if (!parsed.ok) return parsed;
              return { ok: true, protocol: 'uart', source: `file:${o.file}`, ...decode.decodeUartEdges(mapChannels(parsed.channels, o.channels, ['rx']), { baud: o.baud, ...o }) };
            }
            bytes = hexToBytes(f.text);
          }
          if (!bytes) return { ok: false, status: 'blocked', error: 'UART 需要 hex、串口 capture_id 或带 baud 的逻辑 CSV', hint: '先 serial_open + instrument_capture {source:"serial"}，或直接传 hex。' };
          result = { ok: true, protocol: 'uart', ...decode.decodeUartBytes(bytes, { terminator: o.terminator, max_frames: o.max_frames }) };
        } else if (proto === 'i2c' || proto === 'spi') {
          const data = resolveLogic(p, o);
          if (!data.ok) return { ok: false, ...data };
          if (!capId && data.source && data.source.startsWith('capture:')) capId = data.source.slice('capture:'.length);
          if (proto === 'i2c') {
            const chans = mapChannels(data.channels, o.channels, ['scl', 'sda']);
            result = { ok: true, protocol: 'i2c', source: data.source, ...decode.decodeI2c(chans, o) };
          } else {
            const chans = mapChannels(data.channels, o.channels, ['sclk', 'mosi', 'miso', 'cs']);
            result = { ok: true, protocol: 'spi', source: data.source, ...decode.decodeSpi(chans, o) };
          }
        } else return { ok: false, error: 'protocol 需为 i2c / spi / uart' };

        // 解码结果作为证据落盘，便于 test_report/人工复核
        if (capId && result.ok) {
          try {
            const file = path.join(capDir(p), `${capId}.decode.${proto}.json`);
            fs.writeFileSync(file, JSON.stringify({ capture_id: capId, protocol: proto, decoded_at: new Date().toISOString(), result }), 'utf8');
            result.evidence_file = path.relative(p.dir, file).replace(/\\/g, '/');
          } catch (_e) { /* ignore */ }
        }
        result.capture_id = capId || result.capture_id || '';
        return result;
      },
    },
    {
      name: 'power_measure',
      description: '功耗测量闭环：导入/采集功耗 CSV（Time, Current, Voltage）→ 梯形法积分 → 平均/峰值电流、电荷 mAh、能量 mJ、平均功率 mW；可用 markers 按窗口分段（如 boot→idle）。没有数据或样本不足返回 blocked，不估造数值。',
      group: 'instrument',
      readonly: false,
      risk: 'medium',
      cost: 'medium',
      inputSchema: {
        type: 'object',
        properties: {
          capture_id: { type: 'string', description: 'instrument_capture(source=power) 返回的 id' },
          file: { type: 'string', description: '工程内功耗 CSV 相对路径' },
          csv: { type: 'string', description: '直接给 CSV 文本（小样本）' },
          markers: { type: 'array', description: '分窗口标记：[{name:"boot",t:0.5}]（秒，绝对时间）', items: { type: 'object' } },
          supply_voltage: { type: 'number', description: 'CSV 无电压列时用于估算功率的供电电压（V）' },
        },
      },
      handler: async (a) => {
        const p = requireProject();
        const o = a || {};
        let samples = null;
        let source = '';
        let capId = o.capture_id || '';
        if (capId) {
          const r = loadCapture(p, capId);
          if (!r.ok) return r;
          if (!Array.isArray(r.capture.samples)) return { ok: false, status: 'blocked', error: '该 capture 不是功耗数据', hint: '用 instrument_capture {source:"power", file} 先导入功耗 CSV。' };
          samples = r.capture.samples;
          source = `capture:${capId}`;
        } else if (o.csv) {
          const parsed = decode.parsePowerCsv(o.csv);
          if (!parsed.ok) return { ok: false, ...parsed };
          samples = parsed.samples; source = 'inline:csv';
        } else if (o.file) {
          const f = readCsvFile(p, o.file);
          if (!f.ok) return f;
          const parsed = decode.parsePowerCsv(f.text);
          if (!parsed.ok) return { ok: false, ...parsed };
          samples = parsed.samples; source = `file:${o.file}`;
          const saved = saveCapture(p, { kind: 'power', source, samples: capArray(samples, 50000), meta: { columns: parsed.columns } });
          capId = saved.id;
        }
        if (!samples || !samples.length) return { ok: false, status: 'blocked', error: '没有功耗数据', hint: '用 instrument_capture {source:"power", file:"xxx.csv"} 导入，或通过 Joulescope/PPK2 采集。' };
        const sv = Number(o.supply_voltage);
        if (sv > 0) samples = samples.map((s) => ({ ...s, v: s.v === null || s.v === undefined ? sv : s.v }));
        const analysis = decode.analyzePower(samples, { markers: o.markers });
        if (!analysis.ok) return { ok: false, status: 'blocked', ...analysis };
        const evidence = capId ? `capture:${capId}` : (o.file ? `file:${o.file}` : 'inline:csv');
        return {
          ok: true,
          source,
          capture_id: capId,
          evidence,
          ...analysis,
          closed_loop: { measured: true, evidence, note: '数值来自本机采集/导入的原始样本；没有样本的窗口不会给出数值。' },
        };
      },
    },
  ];
  return defs;
}

module.exports = { createInstrumentTools };
