/* 原理图 / 网表分析：精准提取 MCU 引脚分配、外围连接与外设分类。
 * 支持：
 *  - KiCad XML 网表（<export><nets>，精确 net→pin，含 pinfunction）
 *  - Eagle .sch XML（<nets><pinref>，精确 net→pin 名称）
 *  - KiCad 6+ .kicad_sch（S 表达式 + 几何连通推断，内置符号库映射；无法确认时明确降级提示）
 *  - Protel/Telesis .net（(Net (U1-PA0 ...))）
 *  - CubeMX .ioc 固件引脚配置交叉校验
 * 高精度建议：用 KiCad「导出网表 → KiCad XML」或 Eagle .sch，可得到 100% 精确连接。 */
const fs = require('fs');
const path = require('path');
const chips = require('./chips.cjs');

const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'out', 'obj', 'release', 'debug', 'Release', 'Debug', '__pycache__', '.venv', 'venv', '.embedagent']);
const SCHEMATIC_EXTS = ['.kicad_sch', '.sch', '.xml', '.net', '.SchDoc', '.pdf', '.png', '.jpg', '.jpeg'];
const MCU_RE = /^(STM32|GD32|ESP32|ESP8266|MSPM0|MSP430|NRF5|NRF9|RP2040|ATmega|ATtiny|ATTINY|ATMEGA|STM8|CH32|CH55|CH57|STC|LPC|PIC|SAM|ATSAM|TMS|TM4C|RA[0-9]|RX[0-9]|AVR|CC25|CC26|CC32|EFR32|HC32|MM32|APM32|N32|CW32|PY32|BL702|BL602|BK72|N76|C8051|TRAVEO|XMC|TC2|S32K|KE[0-9]|KV[0-9]|KL[0-9]|SAMD|SAML|SAME|MKL|MKV|MKE|MK[0-9]|DSPIC|PIC24|R7FA|R5F|RL78|R8C)/i;

function decodeXml(s) {
  return String(s || '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_m, d) => String.fromCharCode(Number(d)))
    .replace(/&amp;/g, '&');
}

function walkFiles(root, maxDepth, maxFiles) {
  const out = [];
  const stack = [{ dir: root, depth: 0 }];
  while (stack.length && out.length < maxFiles) {
    const cur = stack.pop();
    let ents = [];
    try { ents = fs.readdirSync(cur.dir, { withFileTypes: true }); } catch (_e) { continue; }
    for (const ent of ents) {
      if (ent.isDirectory()) {
        if (cur.depth < maxDepth && !SKIP_DIRS.has(ent.name) && !SKIP_DIRS.has(ent.name.toLowerCase())) {
          stack.push({ dir: path.join(cur.dir, ent.name), depth: cur.depth + 1 });
        }
      } else if (ent.isFile()) {
        out.push(path.join(cur.dir, ent.name));
        if (out.length >= maxFiles) break;
      }
    }
  }
  return out;
}

function findCandidates(projectDir, explicitPath) {
  const files = [];
  if (explicitPath) {
    const abs = path.isAbsolute(explicitPath) ? explicitPath : path.resolve(projectDir, explicitPath);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) files.push(abs);
    else {
      // 也可能是目录：在其内部查找
      try {
        if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
          for (const f of walkFiles(abs, 3, 120)) if (SCHEMATIC_EXTS.includes(path.extname(f))) files.push(f);
        }
      } catch (_e) { /* ignore */ }
    }
  }
  if (!files.length && projectDir && fs.existsSync(projectDir)) {
    const all = walkFiles(projectDir, 4, 400);
    for (const f of all) {
      const ext = path.extname(f);
      if (SCHEMATIC_EXTS.includes(ext)) files.push(f);
    }
  }
  return files;
}

/* ------------------------------ KiCad XML 网表 ------------------------------ */
function parseKiCadXml(text) {
  const comps = [];
  const compRe = /<comp\s+ref="([^"]+)"[^>]*>([\s\S]*?)<\/comp>/g;
  let m;
  while ((m = compRe.exec(text))) {
    const body = m[2];
    const val = (body.match(/<value>([\s\S]*?)<\/value>/) || [])[1];
    const fp = (body.match(/<footprint>([\s\S]*?)<\/footprint>/) || [])[1];
    const lib = (body.match(/<libsource[^>]*lib="([^"]*)"/) || [])[1] || '';
    comps.push({ ref: m[1], value: decodeXml((val || '').trim()), footprint: decodeXml((fp || '').trim()), lib: decodeXml(lib) });
  }
  const nets = new Map();
  const netRe = /<net\s+code="\d+"\s+name="([^"]*)"[^>]*>([\s\S]*?)<\/net>/g;
  while ((m = netRe.exec(text))) {
    const name = decodeXml(m[1]);
    const body = m[2];
    const members = [];
    const nodeRe = /<node\s+ref="([^"]+)"\s+pin="([^"]+)"(?:\s+pinfunction="([^"]*)")?(?:\s+pintype="([^"]*)")?[^>]*\/>/g;
    let n;
    while ((n = nodeRe.exec(body))) {
      members.push({ ref: n[1], pin: n[2], pinFunction: decodeXml(n[3] || ''), pinType: n[4] || '' });
    }
    if (members.length) nets.set(name || `Net-${nets.size + 1}`, members);
  }
  return { format: 'kicad-xml', comps, nets, confidence: 'exact', allPinsKnown: false };
}

/* ------------------------------ Eagle .sch XML ------------------------------ */
function parseEagleSch(text) {
  const comps = [];
  const partsBlock = (text.match(/<parts>([\s\S]*?)<\/parts>/) || [])[1] || '';
  const partRe = /<part\s+([^>]*?)\/?>/g;
  let m;
  while ((m = partRe.exec(partsBlock))) {
    const attrs = {};
    m[1].replace(/(\w+)="([^"]*)"/g, (_a, k, v) => { attrs[k] = decodeXml(v); return ''; });
    if (!attrs.name) continue;
    comps.push({ ref: attrs.name, value: attrs.value || attrs.deviceset || '', footprint: attrs.footprint || '', lib: attrs.library || '' });
  }
  const nets = new Map();
  const netRe = /<net\s+name="([^"]*)"[^>]*>([\s\S]*?)<\/net>/g;
  while ((m = netRe.exec(text))) {
    const name = decodeXml(m[1]);
    const members = [];
    const prRe = /<pinref\s+([^>]*?)\/>/g;
    let p;
    while ((p = prRe.exec(m[2]))) {
      const attrs = {};
      p[1].replace(/(\w+)="([^"]*)"/g, (_a, k, v) => { attrs[k] = decodeXml(v); return ''; });
      if (attrs.part && attrs.pin) members.push({ ref: attrs.part, pin: attrs.pin, pinFunction: attrs.pin });
    }
    if (members.length) nets.set(name || `Net-${nets.size + 1}`, members);
  }
  return { format: 'eagle', comps, nets, confidence: 'exact', allPinsKnown: false };
}

/* ------------------------------ Protel / Telesis .net ------------------------------ */
function parseProtelNet(text) {
  const nets = new Map();
  const compSet = new Map();
  const body = text.replace(/^\s*\[[\s\S]*?\]\s*/, ''); // 去掉文件头 [ ... ]
  const netRe = /\(\s*([^\s()]+)\s+([\s\S]*?)\)\s*(?=\(|$)/g;
  let m;
  let idx = 0;
  while ((m = netRe.exec(body))) {
    idx++;
    const name = m[1];
    const members = [];
    const refRe = /([A-Za-z_][\w.\-]*?)-([A-Za-z0-9_+.\-]+)/g;
    let r;
    while ((r = refRe.exec(m[2]))) {
      const ref = r[1];
      const pin = r[2];
      if (/^\d+$/.test(ref)) continue; // 形如 10k-1 的阻值误匹配
      members.push({ ref, pin, pinFunction: pin });
      if (!compSet.has(ref)) compSet.set(ref, { ref, value: '', footprint: '', lib: '' });
    }
    if (members.length) nets.set(name || `Net-${idx}`, members);
  }
  return { format: 'protel', comps: Array.from(compSet.values()), nets, confidence: 'exact', allPinsKnown: false };
}

/* ------------------------------ KiCad 6+ .kicad_sch ------------------------------ */
function parseSexpr(text) {
  let i = 0;
  const n = text.length;
  function skip() { while (i < n && /\s/.test(text[i])) i++; }
  function parse() {
    skip();
    if (text[i] === '(') {
      i++;
      const arr = [];
      while (true) {
        skip();
        if (i >= n) break;
        if (text[i] === ')') { i++; break; }
        arr.push(parse());
      }
      return arr;
    }
    if (text[i] === '"') {
      i++;
      let s = '';
      while (i < n) {
        const c = text[i++];
        if (c === '\\') {
          const nx = text[i++];
          s += nx === 'n' ? '\n' : nx === 't' ? '\t' : nx === 'r' ? '\r' : nx;
        } else if (c === '"') break;
        else s += c;
      }
      return s;
    }
    let s = '';
    while (i < n && !/[\s()]/.test(text[i])) s += text[i++];
    return s;
  }
  const out = [];
  skip();
  while (i < n) { out.push(parse()); skip(); }
  return out;
}
function head(n) { return Array.isArray(n) && typeof n[0] === 'string' ? n[0] : ''; }
function kids(n, h) { return Array.isArray(n) ? n.filter((x) => Array.isArray(x) && head(x) === h) : []; }
function kid(n, h) { return kids(n, h)[0]; }

function collectLibPins(node, out) {
  if (!Array.isArray(node)) return;
  if (head(node) === 'pin') {
    const at = kid(node, 'at');
    const nm = kid(node, 'name');
    const num = kid(node, 'number');
    if (at && nm && num) {
      const number = String(num[1]);
      if (!out.has(number)) {
        out.set(number, { name: String(nm[1]), x: Number(at[1]) || 0, y: Number(at[2]) || 0 });
      }
    }
    return; // 不再深入 pin 内部
  }
  for (const c of node) if (Array.isArray(c)) collectLibPins(c, out);
}

function mapPin(px, py, rotDeg, variant) {
  let x = px;
  let y = -py; // 符号库 Y 轴向上 → 原理图 Y 轴向下
  if (variant.mirror === 'x') y = -y;
  if (variant.mirror === 'y') x = -x;
  const deg = variant.sign * rotDeg * Math.PI / 180;
  const c = Math.cos(deg);
  const s = Math.sin(deg);
  return { x: x * c - y * s, y: x * s + y * c };
}
const round2 = (v) => Math.round(v * 100) / 100;
const pkey = (x, y) => `${round2(x)},${round2(y)}`;
function distPointSeg(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-9) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function parseKiCadSch(text) {
  const tree = parseSexpr(text);
  const root = tree.find((x) => Array.isArray(x) && head(x) === 'kicad_sch');
  if (!root) throw new Error('不是有效的 KiCad 6+ 原理图（缺少 kicad_sch 根节点）');
  // 1) 符号库引脚
  const libPins = new Map();
  const libNode = kid(root, 'lib_symbols');
  if (libNode) {
    for (const sym of kids(libNode, 'symbol')) {
      const libId = String(sym[1] || '');
      const pins = new Map();
      collectLibPins(sym, pins);
      libPins.set(libId, pins);
    }
  }
  // 2) 导线/标签/结点/不连接标记
  const wires = [];
  const labels = [];
  const junctions = [];
  const noConnects = [];
  (function scanTop(node) {
    if (!Array.isArray(node)) return;
    const h = head(node);
    if (h === 'wire') {
      const pts = kid(node, 'pts');
      if (pts) {
        const xys = kids(pts, 'xy').map((p) => ({ x: Number(p[1]) || 0, y: Number(p[2]) || 0 }));
        for (let i = 0; i + 1 < xys.length; i++) wires.push([xys[i], xys[i + 1]]);
      }
      return;
    }
    if (h === 'label' || h === 'global_label' || h === 'hierarchical_label') {
      const at = kid(node, 'at');
      if (at) labels.push({ name: String(node[1] || ''), x: Number(at[1]) || 0, y: Number(at[2]) || 0 });
      return;
    }
    if (h === 'junction') {
      const at = kid(node, 'at');
      if (at) junctions.push({ x: Number(at[1]) || 0, y: Number(at[2]) || 0 });
      return;
    }
    if (h === 'no_connect') {
      const at = kid(node, 'at');
      if (at) noConnects.push({ x: Number(at[1]) || 0, y: Number(at[2]) || 0 });
      return;
    }
    if (h === 'lib_symbols' || h === 'symbol') return; // 已单独处理
    for (const c of node) if (Array.isArray(c)) scanTop(c);
  })(root);

  // 3) 放置的符号实例
  const insts = [];
  for (const sym of kids(root, 'symbol')) {
    const libId = String((kid(sym, 'lib_id') || [])[1] || '');
    const at = kid(sym, 'at') || [];
    const sx = Number(at[1]) || 0;
    const sy = Number(at[2]) || 0;
    const rot = Number(at[3]) || 0;
    const mirrorNode = kid(sym, 'mirror');
    const mirror = mirrorNode ? String(mirrorNode[1] || '') : '';
    const props = {};
    for (const p of kids(sym, 'property')) {
      if (p[1]) props[String(p[1])] = String(p[2] || '');
    }
    const ref = props.Reference || '';
    const value = props.Value || '';
    const footprint = props.Footprint || '';
    const pins = libPins.get(libId) || new Map();
    if (!ref && !value) continue;
    const isPower = ref.startsWith('#PWR') || /^power:/.test(libId) || /^(GND|AGND|DGND|PGND|VSS|VDD|VCC|VBAT|VDDA|VREF|3V3|3\.3V|\+3V3|\+5V|5V|VIN|VCAP|VEE|EARTH|CHASSIS)\b/i.test(value || '');
    insts.push({ libId, sx, sy, rot, mirror, ref, value, footprint, pins, isPower });
  }

  // 4) 为每个实例选择最佳几何变换（与导线/标签/结点/NC 命中数最多者）
  const anchorPts = [];
  for (const w of wires) { anchorPts.push(w[0], w[1]); }
  for (const l of labels) anchorPts.push({ x: l.x, y: l.y });
  for (const j of junctions) anchorPts.push(j);
  for (const nc of noConnects) anchorPts.push(nc);
  const anchorSet = new Set(anchorPts.map((p) => pkey(p.x, p.y)));
  const variantList = [];
  for (const mirror of ['none', 'x', 'y']) for (const sign of [1, -1]) variantList.push({ mirror, sign });

  const comps = [];
  const points = []; // {x,y,ref,pin,pinName,name?,power?}
  const powerAnchors = [];
  for (const inst of insts) {
    let best = null;
    let bestScore = -1;
    if (inst.pins.size) {
      for (const v of variantList) {
        let score = 0;
        for (const [, pin] of inst.pins) {
          const off = mapPin(pin.x, pin.y, inst.rot, v);
          const px = inst.sx + off.x;
          const py = inst.sy + off.y;
          if (anchorSet.has(pkey(px, py))) score++;
        }
        if (score > bestScore) { bestScore = score; best = v; }
      }
    }
    const chosen = best || { mirror: inst.mirror === 'x' || inst.mirror === 'y' ? inst.mirror : 'none', sign: 1 };
    for (const [num, pin] of inst.pins) {
      const off = mapPin(pin.x, pin.y, inst.rot, chosen);
      const px = inst.sx + off.x;
      const py = inst.sy + off.y;
      if (inst.isPower) {
        powerAnchors.push({ x: px, y: py, name: inst.value || pin.name || 'POWER' });
      } else if (inst.ref) {
        points.push({ x: px, y: py, ref: inst.ref, pin: num, pinName: pin.name || '' });
      }
    }
    if (!inst.isPower && inst.ref) {
      comps.push({ ref: inst.ref, value: inst.value, footprint: inst.footprint, lib: inst.libId, _pinCount: inst.pins.size });
    }
  }
  // 导线/标签/结点/电源符号加入点集
  for (const l of labels) points.push({ x: l.x, y: l.y, label: l.name });
  for (const pa of powerAnchors) points.push({ x: pa.x, y: pa.y, power: pa.name });
  for (const w of wires) {
    points.push({ x: w[0].x, y: w[0].y, wirePoint: true });
    points.push({ x: w[1].x, y: w[1].y, wirePoint: true });
  }

  // 5) 并查集：导线端点 + 落在导线上的点
  const idx = new Map();
  const parent = [];
  for (const p of points) {
    const k = pkey(p.x, p.y);
    if (!idx.has(k)) { idx.set(k, parent.length); parent.push(parent.length); }
  }
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const union = (a, b) => { const ra = find(a); const rb = find(b); if (ra !== rb) parent[rb] = ra; };
  const keyIdx = (p) => idx.get(pkey(p.x, p.y));
  const allPts = [];
  for (const [k] of idx) { const [x, y] = k.split(',').map(Number); allPts.push({ x, y, idx: idx.get(k) }); }
  for (const w of wires) {
    const [a, b] = w;
    const ia = keyIdx(a);
    const ib = keyIdx(b);
    if (ia == null || ib == null) continue;
    union(ia, ib);
    const minx = Math.min(a.x, b.x) - 0.08;
    const maxx = Math.max(a.x, b.x) + 0.08;
    const miny = Math.min(a.y, b.y) - 0.08;
    const maxy = Math.max(a.y, b.y) + 0.08;
    for (const p of allPts) {
      if (p.idx === ia || p.idx === ib) continue;
      if (p.x < minx || p.x > maxx || p.y < miny || p.y > maxy) continue;
      if (distPointSeg(p.x, p.y, a.x, a.y, b.x, b.y) <= 0.08) union(ia, p.idx);
    }
  }
  // 6) 组网名
  const rootName = new Map(); // root -> {label?, power?}
  for (const p of points) {
    const i = idx.get(pkey(p.x, p.y));
    if (i == null) continue;
    const r = find(i);
    const cur = rootName.get(r) || {};
    if (p.label && !cur.label) cur.label = p.label;
    if (p.power && !cur.power) cur.power = p.power;
    rootName.set(r, cur);
  }
  const nets = new Map();
  let auto = 0;
  for (const p of points) {
    if (!p.ref) continue;
    const i = idx.get(pkey(p.x, p.y));
    if (i == null) continue;
    const r = find(i);
    const nm = rootName.get(r) || {};
    const netName = nm.label || nm.power || `__net_${++auto}`;
    if (!nets.has(netName)) nets.set(netName, []);
    nets.get(netName).push({ ref: p.ref, pin: p.pin, pinFunction: p.pinName || p.pin });
  }
  const connectedPins = points.filter((p) => p.ref).length;
  const ncSet = new Set(noConnects.map((n) => pkey(n.x, n.y)));
  const allPinsKnown = true;
  const libPinCount = comps.reduce((a, c) => a + (c._pinCount || 0), 0);
  // 命中率用于置信度提示
  const hitRatio = libPinCount ? connectedPins / libPinCount : 0;
  const confidence = hitRatio >= 0.55 ? 'heuristic-high' : 'heuristic';
  return {
    format: 'kicad6', comps, nets, confidence, allPinsKnown,
    meta: {
      wires: wires.length, labels: labels.length, libPins: libPinCount,
      placedPins: connectedPins, geometryHitRatio: Math.round(hitRatio * 100) / 100,
    },
    _notes: confidence === 'heuristic-high'
      ? ['连接关系由 .kicad_sch 几何连通推断（命中率较高）；如需 100% 精确建议导出 KiCad XML 网表。']
      : ['连接关系由 .kicad_sch 几何推断，命中率偏低（未放置的单元/子图/旋转镜像可能导致偏差）；强烈建议从 KiCad 导出 XML 网表后重新分析。'],
  };
}

/* ------------------------------ 分类与报告 ------------------------------ */
function classifyPin(pinName, netName, connections) {
  const connText = (connections || []).map((c) => `${c.ref || ''} ${c.pin || ''} ${c.pinName || c.pinFunction || ''} ${c.value || ''}`).join(' ');
  const s = `${pinName || ''} ${netName || ''} ${connText}`.toUpperCase();
  if (/(^|[^A-Z])(GND|AGND|DGND|PGND|VSS|VEE|EARTH|CHASSIS)($|[^A-Z])/.test(s) || /(^|[^A-Z])(VDD|VCC|VBAT|VDDA|VREF|VIN|VCAP|3V3|3\.3V|5V|VCCIO)($|[^A-Z0-9])/.test(s)) {
    return { kind: 'power', peripheral: '电源' };
  }
  if (/NRST|RESET|(^|_)RST($|_)/.test(s)) return { kind: 'reset', peripheral: '复位' };
  if (/SWDIO|SWCLK|SWO|JTMS|JTCK|JTDI|JTDO|(^|_)(TMS|TCK|TDO|TDI)($|_)/.test(s)) return { kind: 'debug', peripheral: 'SWD/JTAG 调试' };
  if (/OSC_?(IN|OUT)|XTAL|XIN|XOUT|HSE|LSE/.test(s)) return { kind: 'clock', peripheral: '晶振/时钟' };
  if (/BOOT[01]?/.test(s)) return { kind: 'boot', peripheral: 'BOOT 启动配置' };
  if (/USB|(^|[_\s])(DP|DM)([_\s]|$)|D\+|D-/.test(s)) return { kind: 'peripheral', peripheral: 'USB' };
  if (/CAN|FDCAN/.test(s)) return { kind: 'peripheral', peripheral: 'CAN' };
  if (/UART|USART|LPUART|TXD|RXD|(^|_)(TX|RX)(_|$)/.test(s)) return { kind: 'peripheral', peripheral: 'UART' };
  if (/I2C|IIC|SCL|SDA/.test(s)) return { kind: 'peripheral', peripheral: 'I2C' };
  if (/SPI|MISO|MOSI|SCK|NSS|(^|_)(CS|SS)(_|$)/.test(s)) return { kind: 'peripheral', peripheral: 'SPI' };
  if (/ADC|DAC|AIN|Vref/i.test(s)) return { kind: 'analog', peripheral: 'ADC/DAC' };
  if (/PWM|TIM\d*_CH|CH[1-4]/.test(s)) return { kind: 'peripheral', peripheral: 'PWM/TIM' };
  if (/LED|KEY|BTN|BUTTON|SW[0-9]|RELAY|BUZZER|BEEP|MOTOR|ENC|SENSOR|IRQ|INT|FAULT|ALARM/.test(s)) {
    return { kind: 'gpio', peripheral: 'GPIO/控制' };
  }
  const hasPassive = (connections || []).some((c) => /^(R|C|L|D|LED|SW|KEY|FB|TVS)/i.test(c.ref || ''));
  if (hasPassive) return { kind: 'gpio', peripheral: 'GPIO（接阻容/按键/二极管等）' };
  return { kind: 'gpio', peripheral: 'GPIO/未分类' };
}

function mcuScore(comp) {
  const text = `${comp.value || ''} ${comp.lib || ''} ${comp.ref || ''}`;
  let score = 0;
  let chipHit = null;
  try {
    const hit = chips.lookup(comp.value || '');
    if (hit && (hit.family || hit.name || hit.mcu || hit.id)) { score += 8; chipHit = hit; }
  } catch (_e) { /* ignore */ }
  if (MCU_RE.test(comp.value || '') || MCU_RE.test(comp.lib || '')) score += 6;
  if (/MCU|MPU|CPU|DSP|IC\d|^U\d/i.test(comp.ref || '')) score += 1;
  return { score, chipHit };
}

function parseIocPins(projectDir) {
  const files = walkFiles(projectDir, 3, 300).filter((f) => /\.ioc$/i.test(f));
  if (!files.length) return null;
  const file = files[0];
  const text = fs.readFileSync(file, 'utf8');
  const pins = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_]+)\.Signal=(.+)$/);
    if (!m) continue;
    const pin = m[1];
    if (!/^P[A-K]\d+|^P[A-K]\d+(-[A-Za-z0-9]+)?$|^GPIO/.test(pin) && !/^(PA|PB|PC|PD|PE|PF|PG|PH)\d+$/.test(pin)) continue;
    pins[pin] = pins[pin] || {};
    pins[pin].signal = m[2].trim();
  }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^(P[A-K]\d+)\.GPIO_Label=(.+)$/);
    if (m && pins[m[1]]) pins[m[1]].label = m[2].trim();
  }
  return { file: path.basename(file), pins };
}

function buildReport(parsed, sourceFile, projectDir, opts) {
  const { format, comps, nets, confidence, meta, _notes } = parsed;
  const compMap = new Map(comps.map((c) => [c.ref, c]));

  // 选 MCU
  let mcuRef = opts && opts.mcuRef ? String(opts.mcuRef) : '';
  if (mcuRef && !compMap.has(mcuRef)) {
    // 允许通过 net 里出现但 comps 缺失的情况
    if (!Array.from(nets.values()).some((ms) => ms.some((x) => x.ref === mcuRef))) {
      return { ok: false, error: `未在原理图中找到指定位号 ${mcuRef}` };
    }
  }
  if (!mcuRef) {
    let best = null;
    let bestScore = 0;
    // 统计每个位号的连接引脚数
    const pinCount = new Map();
    for (const members of nets.values()) {
      const seen = new Set();
      for (const m of members) {
        const k = m.ref;
        if (!seen.has(k)) { seen.add(k); pinCount.set(k, (pinCount.get(k) || 0) + 1); }
      }
    }
    for (const c of comps) {
      const sc = mcuScore(c);
      const total = sc.score * 2 + Math.min(pinCount.get(c.ref) || 0, 120) / 12;
      if (total > bestScore) { bestScore = total; best = c; }
    }
    if (!best || bestScore < 4) {
      // 退而求其次：取连接数最多的 U*/IC* 器件
      let maxPins = 0;
      for (const c of comps) {
        const pc = pinCount.get(c.ref) || 0;
        if (/^(U|IC|M)/i.test(c.ref) && pc > maxPins) { maxPins = pc; best = c; }
      }
    }
    if (!best) {
      return {
        ok: false,
        error: '未能从原理图中识别出 MCU 器件（可用 mcu_ref 手动指定位号，如 U1）',
        format, source: sourceFile, components: comps.length, nets: nets.size,
      };
    }
    mcuRef = best.ref;
  }
  const mcuComp = compMap.get(mcuRef) || { ref: mcuRef, value: '', footprint: '', lib: '' };
  const chip = (() => { try { return chips.lookup(mcuComp.value || ''); } catch (_e) { return null; } })();

  // 汇总 MCU 引脚
  const pinMap = new Map();
  for (const [netName, members] of nets) {
    for (const m of members) {
      if (m.ref !== mcuRef) continue;
      const key = String(m.pin);
      const entry = pinMap.get(key) || {
        pin: key, pinName: m.pinFunction || key, nets: [], connections: [], netNames: [],
      };
      if (!entry.pinName && m.pinFunction) entry.pinName = m.pinFunction;
      // 同一引脚若对应多个 pinfunction（KiCad 会为每节点给 pinfunction）
      if (m.pinFunction && m.pinFunction !== key && entry.pinName === key) entry.pinName = m.pinFunction;
      if (!entry.netNames.includes(netName)) {
        entry.netNames.push(netName);
        entry.nets.push(netName);
      }
      for (const other of members) {
        if (other.ref === mcuRef) continue;
        if (entry.connections.some((c) => c.ref === other.ref && c.pin === other.pin)) continue;
        const oc = compMap.get(other.ref);
        entry.connections.push({ ref: other.ref, pin: other.pin, pinName: other.pinFunction || '', value: oc ? oc.value : '' });
      }
      pinMap.set(key, entry);
    }
  }
  const pins = [];
  const counts = {};
  let powerPins = 0;
  for (const entry of pinMap.values()) {
    const netLabel = entry.netNames.find((n) => !/^__net_/.test(n)) || entry.netNames[0] || '';
    const cls = classifyPin(entry.pinName, netLabel, entry.connections);
    if (cls.kind === 'power') powerPins++;
    counts[cls.peripheral] = (counts[cls.peripheral] || 0) + 1;
    pins.push({
      pin: entry.pin,
      pinName: entry.pinName,
      net: netLabel,
      kind: cls.kind,
      peripheral: cls.peripheral,
      connections: entry.connections.slice(0, 8).map((c) => ({ ref: c.ref, value: c.value, pin: c.pin, ...(c.pinName && c.pinName !== c.pin ? { pinName: c.pinName } : {}) })),
    });
  }
  const sortOrder = (p) => {
    const order = ['debug', 'reset', 'boot', 'clock', 'power', 'peripheral', 'analog', 'gpio'];
    return order.indexOf(p.kind);
  };
  pins.sort((a, b) => sortOrder(a) - sortOrder(b) || String(a.pinName).localeCompare(String(b.pinName)));

  // 告警
  const warnings = [];
  if (!pins.length) warnings.push('未提取到 MCU 的连接引脚：可能是原理图格式/几何推断失败，或 MCU 位号选择有误。');
  if (confidence === 'heuristic') warnings.push('当前为 .kicad_sch 几何推断，精度有限；建议导出 KiCad XML 网表（kicad-cli / 文件 → 导出 → 网表）后重试获得精确结果。');
  if (!comps.length) warnings.push('未解析到任何器件（文件格式可能不受支持或内容为空）。');
  if (Object.keys(counts).length === 0 && comps.length) warnings.push('未提取到网络连接，请确认文件是完整原理图/网表而不是符号库或子页。');

  // CubeMX .ioc 交叉校验
  let firmwareCheck = null;
  if (projectDir) {
    try {
      const ioc = parseIocPins(projectDir);
      if (ioc && Object.keys(ioc.pins).length) {
        const mismatches = [];
        const pinByName = new Map();
        for (const p of pins) pinByName.set(String(p.pinName).toUpperCase(), p);
        for (const [pinName, info] of Object.entries(ioc.pins)) {
          const schPin = pinByName.get(pinName.toUpperCase());
          const sig = info.signal || '';
          if (!schPin) { mismatches.push({ pin: pinName, issue: 'CubeMX 使用了该引脚，但原理图中未找到其连接（或该引脚未接线/符号不同）', firmware: sig }); continue; }
          if (sig && !/GPIO_(Input|Output|EXTI|Analog)/i.test(sig)) {
            const sigFamily = /USART|UART|LPUART/i.test(sig) ? 'UART'
              : /I2C|IIC/i.test(sig) ? 'I2C'
                : /SPI/i.test(sig) ? 'SPI'
                  : /CAN|FDCAN/i.test(sig) ? 'CAN'
                    : /USB/i.test(sig) ? 'USB'
                      : /ADC|DAC/i.test(sig) ? 'ADC/DAC'
                        : /TIM|PWM/i.test(sig) ? 'PWM/TIM' : '';
            const ignoreKinds = schPin.kind === 'power' || schPin.kind === 'debug' || schPin.kind === 'clock' || schPin.kind === 'reset';
            if (sigFamily && !ignoreKinds && !String(schPin.peripheral || '').toUpperCase().includes(sigFamily.toUpperCase())) {
              mismatches.push({
                pin: pinName,
                issue: `固件把该引脚配置为 ${sig}，但原理图网络看起来是「${schPin.peripheral}」（net=${schPin.net || '未命名'}）`,
                firmware: sig, schematic: schPin.net,
                connection: schPin.connections.map((c) => `${c.ref}${c.value ? '(' + c.value + ')' : ''}`).join(', '),
              });
            }
          }
        }
        firmwareCheck = { source: ioc.file, configuredPins: Object.keys(ioc.pins).length, mismatches: mismatches.slice(0, 20) };
      }
    } catch (_e) { /* ignore */ }
  }

  const maxPins = 160;
  return {
    ok: true,
    engine: 'js',
    format,
    confidence,
    source: sourceFile ? path.basename(sourceFile) : '',
    elapsed_ms: 0,
    summary: {
      components: comps.length,
      nets: nets.size,
      mcu: mcuRef,
      mcuValue: mcuComp.value || '',
      mcuChip: chip && (chip.family || chip.name) ? (chip.family || chip.name) : undefined,
      connectedPins: pins.length,
      powerPins,
      peripheralCounts: counts,
      ...(meta || {}),
    },
    mcu: { ref: mcuRef, value: mcuComp.value || '', footprint: mcuComp.footprint || '', lib: mcuComp.lib || '' },
    pins: pins.slice(0, maxPins),
    pinsTruncated: pins.length > maxPins,
    peripherals: Object.entries(counts).filter(([k]) => k !== '电源').sort((a, b) => b[1] - a[1]).map(([peripheral, count]) => ({ peripheral, count })),
    firmwareCheck,
    warnings,
    notes: (_notes || []).concat([
      '高精度建议：KiCad 请导出 XML 网表（.xml）或 Eagle .sch；Altium 二进制 .SchDoc / PDF / 图片无法直接解析，请先用 Altium 导出 KiCad/Protel 网表。',
    ]),
  };
}

function detectFormat(file, text) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.schdoc') return 'altium';
  if (ext === '.pdf') return 'pdf';
  if (ext === '.png' || ext === '.jpg' || ext === '.jpeg') return 'image';
  if (/<export[\s>]/i.test(text) && /<nets[\s>]/i.test(text) && /<components[\s>]/i.test(text)) return 'kicad-xml';
  if (/<eagle[\s>]/i.test(text) && /<schematic[\s>]/i.test(text)) return 'eagle';
  if (text.includes('(kicad_sch')) return 'kicad6';
  if (/EESchema Schematic File/i.test(text)) return 'kicad-legacy';
  if (/^\s*\[\s*\n/.test(text) || (ext === '.net' && /\(\s*\S+\s*\n/.test(text))) return 'protel';
  if (ext === '.kicad_sch') return 'kicad6';
  return 'unknown';
}

function parseByFormat(format, text) {
  if (format === 'kicad-xml') return parseKiCadXml(text);
  if (format === 'eagle') return parseEagleSch(text);
  if (format === 'kicad6') return parseKiCadSch(text);
  if (format === 'protel') return parseProtelNet(text);
  if (format === 'kicad-legacy') {
    throw new Error('KiCad 5 及更早的 .sch 旧格式暂不支持直接解析；请用 KiCad 6+ 打开后另存，或导出 XML 网表（推荐）再分析。');
  }
  if (format === 'altium') {
    throw new Error('Altium .SchDoc 是二进制 OLE 复合文档，无法离线直接解析；请在 Altium 中导出 KiCad/Protel 网表，或使用 Altium 原理图导出功能后再分析。');
  }
  if (format === 'pdf' || format === 'image') {
    throw new Error('PDF/图片原理图需要 OCR/多模态模型识别，无法保证引脚级准确；建议优先使用 EDA 导出的网表文件（KiCad XML / Eagle .sch / Protel .net）以保证 100% 精准。');
  }
  throw new Error('无法识别的原理图/网表格式；支持：KiCad 6+ .kicad_sch、KiCad XML 网表 .xml、Eagle .sch、Protel/.net。');
}

function analyze(projectDir, opts) {
  const started = Date.now();
  const o = opts || {};
  const candidates = findCandidates(projectDir, o.file);
  const supported = candidates.filter((f) => {
    const ext = path.extname(f).toLowerCase();
    if (ext === '.schdoc' || ext === '.pdf' || ext === '.png' || ext === '.jpg' || ext === '.jpeg') return false;
    return true;
  });
  if (!candidates.length) {
    return {
      ok: false,
      error: '未在工程目录找到原理图/网表文件（支持 .kicad_sch / .sch / KiCad XML 网表 .xml / Protel .net）',
      hint: '把原理图/网表放到工程目录，或用 path 参数指定文件；推荐从 EDA 导出网表（KiCad XML 或 Eagle .sch）以获得 100% 精准引脚连接。',
      elapsed_ms: Date.now() - started,
    };
  }
  if (!supported.length) {
    const f = candidates[0];
    return {
      ok: false,
      error: `找到 ${path.basename(f)}，但不支持直接解析该格式（Altium .SchDoc/PDF/图片）。`,
      hint: '请在 EDA 中导出网表：KiCad 推荐「导出 → 网表 → KiCad XML」；Altium 可用「导出 → 网表（Protel）」；Eagle 直接用 .sch。',
      candidates: candidates.map((x) => path.relative(projectDir || '.', x).replace(/\\/g, '/')).slice(0, 12),
      elapsed_ms: Date.now() - started,
    };
  }
  // 选择待分析文件：优先用户显式指定；否则按 网表(xml/eagle) > kicad_sch > net 排序
  const priority = (f) => {
    const rel = path.basename(f).toLowerCase();
    if (rel.includes('net') && rel.endsWith('.xml')) return 0;
    const ext = path.extname(f).toLowerCase();
    if (ext === '.xml') return 1;
    if (ext === '.sch') return 2;
    if (ext === '.kicad_sch') return 3;
    if (ext === '.net') return 4;
    return 5;
  };
  supported.sort((a, b) => priority(a) - priority(b));
  const chosen = o.file ? supported[0] : supported[0];
  let text = '';
  try { text = fs.readFileSync(chosen, 'utf8'); } catch (e) {
    return { ok: false, error: `读取文件失败：${String(e && e.message ? e.message : e)}`, elapsed_ms: Date.now() - started };
  }
  if (!text || text.length > 60 * 1024 * 1024) {
    return { ok: false, error: '文件为空或过大（>60MB），无法解析', elapsed_ms: Date.now() - started };
  }
  const format = detectFormat(chosen, text);
  let parsed;
  try { parsed = parseByFormat(format, text); } catch (e) {
    return {
      ok: false,
      error: String(e && e.message ? e.message : e),
      format,
      source: path.basename(chosen),
      candidates: supported.map((x) => path.relative(projectDir || '.', x).replace(/\\/g, '/')).slice(0, 12),
      elapsed_ms: Date.now() - started,
    };
  }
  const report = buildReport(parsed, chosen, projectDir, o);
  report.elapsed_ms = Date.now() - started;
  report.candidates = supported.map((x) => path.relative(projectDir || '.', x).replace(/\\/g, '/')).slice(0, 12);
  report.relativePath = projectDir ? path.relative(projectDir, chosen).replace(/\\/g, '/') : chosen;
  return report;
}

module.exports = { analyze, parseKiCadXml, parseEagleSch, parseKiCadSch, parseProtelNet, detectFormat, classifyPin, findCandidates };
