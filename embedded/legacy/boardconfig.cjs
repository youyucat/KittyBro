/* 板级配置解析：STM32CubeMX .ioc 引脚/外设表 + Zephyr Devicetree (.dts/.dtsi/.overlay) 节点/属性查询。
 * 纯文本离线解析，不依赖任何外部工具。 */

function stripDtsComments(text) {
  return String(text || '').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

/* ------------------------------ STM32CubeMX .ioc ------------------------------ */
function parseIoc(text, filePath) {
  const kv = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + 1).trim();
    if (!(k in kv)) kv[k] = v;
  }
  const pinNames = new Set();
  const pinData = new Map();
  const ensurePin = (pin) => {
    const key = String(pin || '').trim();
    if (!key) return null;
    // 处理 PH0-OSC_IN 这类 Mcu.PinN 值：拆出纯引脚与后缀功能
    const m = key.match(/^(P[A-Z]\d+)(?:-(.+))?$/);
    const name = m ? m[1] : key;
    if (!pinData.has(name)) pinData.set(name, { pin: name, hint: m && m[2] ? m[2] : undefined });
    return name;
  };
  for (const [k, v] of Object.entries(kv)) {
    if (/^Mcu\.Pin\d+$/.test(k) && v) { pinNames.add(v); ensurePin(v); }
  }
  for (const [k, v] of Object.entries(kv)) {
    const m = k.match(/^(P[A-Z]\d+)\.(Signal|Mode|GPIO_Label|GPIOParameters)$/);
    if (!m) continue;
    const name = ensurePin(m[1]);
    if (!name) continue;
    const d = pinData.get(name);
    if (m[2] === 'Signal') d.signal = v;
    else if (m[2] === 'Mode') d.mode = v;
    else if (m[2] === 'GPIO_Label') d.label = v;
  }
  const pins = Array.from(pinData.values()).filter((p) => p.signal || p.mode || p.label || p.hint);
  const ips = [];
  for (const k of Object.keys(kv)) {
    const m = k.match(/^Mcu\.IP\d+$/);
    if (m && kv[k] && !ips.includes(kv[k])) ips.push(kv[k]);
  }
  const clock = {};
  for (const [k, v] of Object.entries(kv)) {
    if (/^(RCC\.(?:HSE_VALUE|HSE_STARTUP|PLLM|PLLN|PLLP|PLLQ|PLLR|AHBCLKDivider|APB1CLKDivider|APB2CLKDivider|SYSCLKFreq_VALUE)|Mcu\.CPN|Mcu\.Family|Mcu\.Name|Mcu\.Package|Mcu\.UserName|Mcu\.UserType|ProjectManager\.ProjectName|board)$/.test(k)) {
      if (v) clock[k] = v;
    }
  }
  return {
    kind: 'stm32cubemx-ioc',
    file: filePath,
    mcu: kv['Mcu.UserName'] || kv['Mcu.Name'] || kv['Mcu.CPN'] || '',
    family: kv['Mcu.Family'] || '',
    package: kv['Mcu.Package'] || '',
    project: kv['ProjectManager.ProjectName'] || kv['board'] || '',
    clock,
    pin_count: pins.length,
    pins,
    ips,
    ip_count: ips.length,
  };
}

function filterIoc(ioc, query) {
  if (!query) return ioc;
  const q = String(query).toLowerCase();
  const pins = ioc.pins.filter((p) => [p.pin, p.signal, p.mode, p.label, p.hint].some((x) => x && String(x).toLowerCase().includes(q)));
  const ips = ioc.ips.filter((x) => x.toLowerCase().includes(q));
  const mcuHit = [ioc.mcu, ioc.family, ioc.package, ioc.project].some((x) => x && String(x).toLowerCase().includes(q));
  return { ...ioc, pins, ips, matched: { pins: pins.length, ips: ips.length, mcu: mcuHit }, total_pin_count: ioc.pin_count, total_ip_count: ioc.ip_count };
}

/* ------------------------------ Devicetree ------------------------------ */
function parseDtsNodes(text) {
  const src = stripDtsComments(text);
  const nodes = [];
  const stack = []; // { node, bodyStart, headerStart }
  let i = 0;
  const len = src.length;
  // 找到当前语句起点（上一个 ; { } 之后）
  const findStmtStart = (pos) => {
    let j = pos;
    while (j > 0 && !';{}'.includes(src[j - 1])) j--;
    return j;
  };
  while (i < len) {
    const ch = src[i];
    if (ch === '{') {
      const start = findStmtStart(i);
      const header = src.slice(start, i).replace(/\s+/g, ' ').trim();
      // 排除属性里罕见的 { }（如宏），只认看起来像节点头的
      const parent = stack.length ? stack[stack.length - 1].node : null;
      const colonIdx = header.indexOf(':');
      let labels = [];
      let name = header;
      if (colonIdx >= 0) {
        labels = header.slice(0, colonIdx).split(/\s+/).filter(Boolean);
        name = header.slice(colonIdx + 1).trim();
      }
      name = name.replace(/^&/, '&').trim();
      const node = {
        name: name || '(anonymous)',
        labels,
        header,
        path: parent ? (parent.path === '/' ? `/${name || '(anonymous)'}` : `${parent.path}/${name || '(anonymous)'}`) : (name || '/'),
        properties: {},
        file: null,
      };
      stack.push({ node, bodyStart: i + 1 });
      nodes.push(node);
      i++;
      continue;
    }
    if (ch === '}' && stack.length) {
      const frame = stack.pop();
      const body = src.slice(frame.bodyStart, i);
      // 只解析该节点直接属性（去掉嵌套子节点花括号块）
      let depth = 0; let cur = '';
      const stmts = [];
      for (let k = 0; k < body.length; k++) {
        const c = body[k];
        if (c === '{') { depth++; cur += c; continue; }
        if (c === '}') { depth--; cur += c; continue; }
        if (c === ';' && depth === 0) { stmts.push(cur); cur = ''; continue; }
        cur += c;
      }
      for (const st of stmts) {
        const s = st.replace(/\s+/g, ' ').trim();
        if (!s) continue;
        const eq = s.indexOf('=');
        if (eq >= 0) {
          const key = s.slice(0, eq).trim();
          const val = s.slice(eq + 1).trim();
          if (/^[A-Za-z0-9_,.+#?@-]+$/.test(key)) frame.node.properties[key] = val;
        } else if (/^[A-Za-z0-9_,.+#?@-]+$/.test(s)) {
          frame.node.properties[s] = true;
        }
      }
      i++;
      continue;
    }
    i++;
  }
  return nodes.filter((n) => n.name !== '/dts-v1/' && n.name !== '/plugin/');
}

function summarizeDtsNodes(nodes, filePath) {
  const withCompat = nodes.filter((n) => n.properties && (n.properties.compatible || n.properties.status || n.properties.reg));
  // 按节点路径去重（同一节点可能被多个文件 overlay 重新打开，保留最后一个）
  const map = new Map();
  for (const n of nodes) {
    if (n.properties && Object.keys(n.properties).length === 0 && !n.labels.length && !withCompat.includes(n)) continue;
    map.set(n.path, n);
  }
  return Array.from(map.values()).map((n) => ({
    path: n.path,
    name: n.name,
    labels: n.labels && n.labels.length ? n.labels : undefined,
    status: n.properties.status ? String(n.properties.status) : undefined,
    compatible: n.properties.compatible ? String(n.properties.compatible) : undefined,
    reg: n.properties.reg ? String(n.properties.reg) : undefined,
    interrupts: n.properties.interrupts ? String(n.properties.interrupts) : undefined,
    file: n.file || filePath,
    property_count: Object.keys(n.properties || {}).length,
  }));
}

function searchDtsNodes(nodes, filePath, query) {
  const q = String(query || '').toLowerCase();
  const hits = [];
  for (const n of nodes) {
    const hay = [n.name, n.path, ...(n.labels || []), ...Object.entries(n.properties || {}).flatMap(([k, v]) => [k, typeof v === 'string' ? v : ''])].join(' ').toLowerCase();
    if (!hay.includes(q)) continue;
    hits.push({
      path: n.path, name: n.name,
      labels: n.labels && n.labels.length ? n.labels : undefined,
      file: n.file || filePath,
      properties: Object.fromEntries(Object.entries(n.properties || {}).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 160) : v])),
    });
  }
  return hits;
}

/* ------------------------------ TI SysConfig (.syscfg) ------------------------------ */
function parseSyscfg(text, filePath) {
  const src = String(text || '');
  const devM = src.match(/v2CliArgs\s+--device\s+"([^"]+)"/) || src.match(/--device\s+"([^"]+)"/);
  const pkgM = src.match(/v2CliArgs[^\n]*--package\s+"([^"]+)"/) || src.match(/--package\s+"([^"]+)"/);
  const device = devM ? devM[1] : '';
  const pkg = pkgM ? pkgM[1] : '';
  // 实例显示名：UART0.$name = "UART_0";
  const names = {};
  for (const line of src.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_]\w*)\.\$name\s*=\s*"([^"]+)"/);
    if (m) names[m[1]] = m[2];
  }
  const pins = [];
  const seen = new Set();
  for (const line of src.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_]\w*)\.([A-Za-z0-9_.$]+?)\s*=\s*"((?:P[A-Z]|PA|PB|PC|PA\d)[0-9A-Za-z_]*)"\s*;/);
    let signal = '';
    let pin = '';
    let mod = '';
    let prop = '';
    let via = '';
    const asg = line.match(/^\s*([A-Za-z_]\w*)\.([A-Za-z0-9_.$]+?)\.\$(assign|suggestSolution)\s*=\s*"((?:P[A-Z])[0-9]{1,2})"\s*;/);
    if (asg) {
      mod = asg[1]; prop = asg[2]; via = asg[3]; pin = asg[4];
      signal = `${mod}.${prop.replace(/\.\$?/g, '.')}`;
    } else if (m) {
      const m2 = line.match(/^\s*([A-Za-z_]\w*)\.([A-Za-z0-9_.$]+?)\s*=\s*"(P[A-Z][0-9]{1,2})"\s*;/);
      if (!m2) continue;
      mod = m2[1]; prop = m2[2]; pin = m2[3]; via = 'value';
      signal = `${mod}.${prop}`;
    } else continue;
    const key = `${pin}|${signal}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pins.push({ pin, signal, instance: names[mod] || mod, property: prop, via, raw: line.trim() });
  }
  const modules = Object.entries(names).map(([k, v]) => `${k} = ${v}`);
  return {
    kind: 'ti-sysconfig',
    file: filePath || '',
    device,
    package: pkg,
    modules,
    pins,
    pin_count: pins.length,
    notes: 'SysConfig 的 $assign 表示用户固定引脚；$suggestSolution 为工具建议引脚（可在 SysConfig GUI 调整）。',
  };
}

function filterSyscfg(cfg, query) {
  if (!query) return cfg;
  const q = String(query).toLowerCase();
  const pins = cfg.pins.filter((p) => [p.pin, p.signal, p.instance, p.property, p.via].some((x) => x && String(x).toLowerCase().includes(q)));
  const mods = cfg.modules.filter((m) => m.toLowerCase().includes(q));
  return { ...cfg, pins, modules: mods, matched: { pins: pins.length, modules: mods.length } };
}

module.exports = { parseIoc, filterIoc, parseDtsNodes, summarizeDtsNodes, searchDtsNodes, parseSyscfg, filterSyscfg };
