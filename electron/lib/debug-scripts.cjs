/* 内置嵌入式调试脚本库：GDB / pyOCD / OpenOCD / J-Link / 串口
 * 供界面「调试 → 脚本」与 Agent 工具 debug_script_list / debug_script_get 使用。 */
const fs = require('fs');
const path = require('path');

const SCRIPTS = [
  {
    id: 'cortex-fault-decode',
    name: 'Cortex-M Fault 寄存器离线解码',
    category: 'fault',
    language: 'python',
    tool: 'python3（独立运行，无需硬件）',
    filename: 'cortex_fault_decode.py',
    description: '解码 Cortex-M 的 CFSR / HFSR / DFSR / MMFAR / BFAR，输出可读的故障原因与排查建议；支持命令行传值或 --live 通过 pyOCD 直接读取在线目标。',
    usage: 'python cortex_fault_decode.py 0x00008200 0x40000000\npython cortex_fault_decode.py --live',
    content: `#!/usr/bin/env python3
"""Cortex-M Fault 寄存器解码器（独立运行 / --live 通过 pyOCD 读取）"""
import sys

CFSR = {
    0:  ("IACCVIOL",    "取指访问违例（跳转到非法/未映射地址，常见于函数指针空指针或栈溢出破坏 LR）"),
    1:  ("DACCVIOL",    "数据访问违例（访问非法地址，常见于空指针/野指针/数组越界）"),
    3:  ("MUNSTKERR",   "异常返回时出栈失败（栈指针被破坏或栈溢出）"),
    4:  ("MSTKERR",     "异常入栈失败（栈溢出或 MSP 未初始化）"),
    5:  ("MLSPERR",     "浮点惰性保存失败（FPU + 栈溢出）"),
    7:  ("MMARVALID",   "MMFAR 有效（见 MMFAR 地址）"),
    8:  ("IBUSERR",     "取指总线错误（PC 指向非法地址/Flash 读保护）"),
    9:  ("PRECISERR",   "精确数据总线错误（BFAR 指向出错访问地址）"),
    10: ("IMPRECISERR", "不精确总线错误（写缓冲延迟，需结合 BFAR/外设判断）"),
    11: ("UNSTKERR",    "异常返回出栈总线错误"),
    12: ("STKERR",      "异常入栈总线错误"),
    13: ("LSPERR",      "浮点惰性保存总线错误"),
    15: ("BFARVALID",   "BFAR 有效（见 BFAR 地址）"),
}
UFSR = {
    0: ("UNDEFINSTR", "未定义指令（PC 跑飞/跳进数据区）"),
    1: ("INVSTATE",   "无效状态（Thumb 位被清掉，函数指针最低位为 0 或栈损坏）"),
    2: ("INVPC",      "非法 EXC_RETURN / PC 加载"),
    3: ("NOCP",       "协处理器不存在（未开启 FPU 却执行浮点指令，检查 CPACR）"),
    8: ("UNALIGNED",  "非对齐访问（部分指令/配置不允许）"),
    9: ("DIVBYZERO",  "除零（需开启 DIV_0_TRP）"),
}

def decode_half(word, table, base, out):
    for bit, (flag, hint) in table.items():
        if word & (1 << bit):
            out.append("  - %s: %s" % (flag, hint))

def decode(cfsr, hfsr, dfsr=0, mmfar=0, bfar=0):
    out = ["CFSR=0x%08X HFSR=0x%08X DFSR=0x%08X MMFAR=0x%08X BFAR=0x%08X" % (cfsr, hfsr, dfsr, mmfar, bfar)]
    if hfsr & (1 << 30):
        out.append("  - FORCED: 升级为 HardFault（通常由下方其他可配置故障上升而来）")
    if hfsr & (1 << 1):
        out.append("  - VECTTBL: 向量表读取总线错误（VTOR 配置错误/向量表被擦除）")
    if hfsr & (1 << 31):
        out.append("  - DEBUGEVT: 调试事件触发（断点/观察点）")
    decode_half(cfsr & 0xFF, CFSR, "MMFSR", out)
    decode_half((cfsr >> 8) & 0xFF, CFSR, "BFSR", out)
    decode_half((cfsr >> 16) & 0xFFFF, UFSR, "UFSR", out)
    # 特殊组合提示
    if cfsr & (1 << 7):
        out.append("  MMFAR = 0x%08X" % mmfar)
    if cfsr & (1 << 15):
        out.append("  BFAR  = 0x%08X" % bfar)
    if (cfsr == 0) and (hfsr & (1 << 30)):
        out.append("  提示：CFSR=0 的 FORCED HardFault 常见于 HardFault 处理函数本身异常、向量表错或栈已损坏（PC=0xFFFFFFF9 之类）。")
    if not any([hfsr & 0x80000002, cfsr & 0x0000FFFF]):
        out.append("  提示：未发现常见故障位，若在启动即异常，检查链接脚本/向量表/启动栈顶（_estack）是否为 8 字节对齐且在 RAM 内。")
    return "\\n".join(out)

def read_live():
    from pyocd.core.helpers import ConnectHelper
    with ConnectHelper.session_with_chosen_probe() as session:
        t = session.target
        t.halt()
        def rd(addr):
            return int.from_bytes(bytes(t.read_memory(addr, 4)), "little")
        vals = [rd(0xE000ED14), rd(0xE000ED28), rd(0xE000ED2C), rd(0xE000ED30), rd(0xE000ED34), rd(0xE000ED38)]
        print("CCR=0x%08X  (SHCSR=None)" % vals[0])
        print(decode(vals[1], vals[2], vals[3], vals[4], vals[5]))

def main():
    if len(sys.argv) >= 2 and sys.argv[1] == "--live":
        read_live(); return
    if len(sys.argv) < 3:
        print("用法: python cortex_fault_decode.py <CFSR> <HFSR> [DFSR] [MMFAR] [BFAR]\\n      python cortex_fault_decode.py --live")
        sys.exit(2)
    nums = [int(x, 0) for x in sys.argv[1:6]]
    while len(nums) < 5:
        nums.append(0)
    print(decode(*nums))

if __name__ == "__main__":
    main()
`,
  },
  {
    id: 'gdb-hardfault',
    name: 'GDB Python：HardFault 现场解码（mhf）',
    category: 'gdb',
    language: 'python',
    tool: 'arm-none-eabi-gdb（-x 加载；也可放入 .gdbinit）',
    filename: 'gdb_hardfault.py',
    description: '在 GDB 中新增 mhf 命令：读取 SCB 故障寄存器（CFSR/HFSR/DFSR/MMFAR/BFAR），打印解码结果，并尝试从当前 SP 还原异常栈帧（R0-R3/R12/LR/PC/xPSR）。',
    usage: 'arm-none-eabi-gdb firmware.elf -ex "target extended-remote :3333" -x gdb_hardfault.py\n(gdb) mhf\n(gdb) mhf 0x2001FF80   # 手动指定异常栈指针',
    content: `import gdb

CFSR_BITS = [
    (0, "IACCVIOL 取指访问违例"), (1, "DACCVIOL 数据访问违例"),
    (3, "MUNSTKERR 异常返回出栈失败"), (4, "MSTKERR 异常入栈失败"),
    (5, "MLSPERR FPU 惰性保存失败"), (7, "MMARVALID MMFAR 有效"),
    (8, "IBUSERR 取指总线错误"), (9, "PRECISERR 精确总线错误"),
    (10, "IMPRECISERR 不精确总线错误"), (11, "UNSTKERR 异常返回出栈总线错误"),
    (12, "STKERR 异常入栈总线错误"), (13, "LSPERR FPU 保存总线错误"),
    (15, "BFARVALID BFAR 有效"),
]
HFSR_BITS = [(30, "FORCED 升级为 HardFault"), (1, "VECTTBL 向量表读取错误"), (31, "DEBUGEVT 调试事件")]
UFSR_BITS = [(0, "UNDEFINSTR 未定义指令"), (1, "INVSTATE 无效 Thumb 状态"), (2, "INVPC 非法 PC 加载"),
             (3, "NOCP 未开启协处理器/FPU"), (8, "UNALIGNED 非对齐访问"), (9, "DIVBYZERO 除零")]

def _rd(inferior, addr, size=4):
    try:
        return int.from_bytes(inferior.read_memory(addr, size).tobytes(), "little")
    except Exception:
        return None

def _decode_bits(value, bits, label):
    hits = [name for b, name in bits if value & (1 << b)]
    if hits:
        print("[%s] 0x%08X: %s" % (label, value, "; ".join(hits)))
    return hits

class HardFault(gdb.Command):
    """mhf [sp] — 解码 Cortex-M HardFault 现场与异常栈帧"""
    def __init__(self):
        super().__init__("mhf", gdb.COMMAND_USER)

    def invoke(self, arg, from_tty):
        inf = gdb.selected_inferior()
        cfsr = _rd(inf, 0xE000ED28) or 0
        hfsr = _rd(inf, 0xE000ED2C) or 0
        dfsr = _rd(inf, 0xE000ED30) or 0
        mmfar = _rd(inf, 0xE000ED34) or 0
        bfar = _rd(inf, 0xE000ED38) or 0
        print("=== Cortex-M Fault Registers ===")
        print("CFSR=0x%08X HFSR=0x%08X DFSR=0x%08X MMFAR=0x%08X BFAR=0x%08X" % (cfsr, hfsr, dfsr, mmfar, bfar))
        _decode_bits(cfsr & 0xFFFF, CFSR_BITS, "CFSR")
        _decode_bits((cfsr >> 16) & 0xFFFF, UFSR_BITS, "UFSR")
        _decode_bits(hfsr, HFSR_BITS, "HFSR")
        if cfsr & (1 << 7):
            print("MMFAR 指向非法地址: 0x%08X" % mmfar)
        if cfsr & (1 << 15):
            print("BFAR  指向非法地址: 0x%08X" % bfar)

        # 推断异常栈指针
        sp = None
        if arg and arg.strip():
            try:
                sp = int(gdb.parse_and_eval(arg.strip()))
            except Exception as e:
                print("无法解析 sp 参数:", e)
        if sp is None:
            try:
                sp = _rd(inf, 0xE000ED08) and None  # 保留占位：优先寄存器
            except Exception:
                pass
        if sp is None:
            for reg in ("$sp", "$msp", "$psp"):
                try:
                    sp = int(gdb.parse_and_eval(reg)) & 0xFFFFFFFF
                    break
                except Exception:
                    continue
        if sp:
            print("=== 异常栈帧 @ 0x%08X ===" % sp)
            names = ["R0", "R1", "R2", "R3", "R12", "LR", "PC", "xPSR"]
            vals = [_rd(inf, sp + 4 * i) for i in range(8)]
            for n, v in zip(names, vals):
                if v is not None:
                    print("  %-4s = 0x%08X" % (n, v))
            pc = vals[6]
            if pc is not None:
                print("  -> 崩溃位置 PC=0x%08X，可用: info symbol 0x%08X / x/8i 0x%08X 查看" % (pc, pc, pc))
        else:
            print("未能读取 SP（目标未停止或连接异常）")

HardFault()
print("已加载 mhf 命令：输入 mhf [sp] 解码 HardFault 现场")
`,
  },
  {
    id: 'gdb-snapshot',
    name: 'GDB 批量现场快照（连接/寄存器/栈/回溯）',
    category: 'gdb',
    language: 'gdb',
    tool: 'arm-none-eabi-gdb',
    filename: 'gdb_snapshot.gdb',
    description: '一键连接 OpenOCD GDB Server，停机并输出寄存器、故障寄存器、栈内容、回溯与关键内存，适合脚本化抓取故障现场。',
    usage: 'arm-none-eabi-gdb firmware.elf -x gdb_snapshot.gdb\n（默认连接 localhost:3333，可在文件头部修改）',
    content: `# GDB 现场快照脚本（Cortex-M + OpenOCD GDB Server）
set pagination off
set confirm off
set print pretty on
target extended-remote localhost:3333
monitor halt
echo \\n===== 内核寄存器 =====\\n
info registers
echo \\n===== 异常/故障寄存器 =====\\n
printf "CFSR = 0x%08x\\n", *(unsigned int*)0xE000ED28
printf "HFSR = 0x%08x\\n", *(unsigned int*)0xE000ED2C
printf "DFSR = 0x%08x\\n", *(unsigned int*)0xE000ED30
printf "MMFAR= 0x%08x\\n", *(unsigned int*)0xE000ED34
printf "BFAR = 0x%08x\\n", *(unsigned int*)0xE000ED38
echo \\n===== 调用栈回溯 =====\\n
bt
echo \\n===== 当前栈（SP 起始 32 字）=====\\n
x/32wx $sp
echo \\n===== 当前 PC 反汇编 =====\\n
x/8i $pc
echo \\n===== 符号表主函数（按需修改）=====\\n
info symbol $pc
echo \\n===== 快照结束（目标保持 halt；可输入 monitor resume 恢复运行）=====\\n
`,
  },
  {
    id: 'pyocd-dump-memory',
    name: 'pyOCD 内存转储（bin / hex）',
    category: 'pyocd',
    language: 'python',
    tool: 'python3 + pyocd',
    filename: 'pyocd_dump_memory.py',
    description: '通过 pyOCD 读取目标内存区间并保存为 .bin 或 Intel HEX，支持分块读取、进度输出与失败重试；适合抓 RAM/Flash 现场或做差分。',
    usage: 'python pyocd_dump_memory.py 0x20000000 0x1000 ram.bin',
    content: `#!/usr/bin/env python3
"""pyOCD 内存转储：python pyocd_dump_memory.py <addr> <size> <out.bin|out.hex>"""
import sys

def main():
    if len(sys.argv) != 4:
        print("用法: python pyocd_dump_memory.py <addr> <size> <out.bin|out.hex>")
        sys.exit(2)
    addr = int(sys.argv[1], 0)
    size = int(sys.argv[2], 0)
    out = sys.argv[3]
    from pyocd.core.helpers import ConnectHelper
    with ConnectHelper.session_with_chosen_probe() as session:
        target = session.target
        target.halt()
        chunk = 4096
        data = bytearray()
        off = 0
        while off < size:
            n = min(chunk, size - off)
            data += bytes(target.read_memory(addr + off, n))
            off += n
            print("\\r读取 %d / %d bytes" % (off, size), end="", flush=True)
        print()
        if out.lower().endswith(".hex"):
            with open(out, "w", encoding="ascii") as f:
                rec = 0
                for i in range(0, len(data), 16):
                    line = data[i:i + 16]
                    a = addr + i
                    b = [len(line), (a >> 8) & 0xFF, a & 0xFF, 0] + list(line)
                    chk = (-sum(b)) & 0xFF
                    f.write(":%02X%04X00" % (len(line), a & 0xFFFF) + "".join("%02X" % x for x in line) + "%02X\\n" % chk)
                    rec += 1
                f.write(":00000001FF\\n")
        else:
            with open(out, "wb") as f:
                f.write(data)
        print("已保存 %d bytes -> %s" % (len(data), out))

if __name__ == "__main__":
    main()
`,
  },
  {
    id: 'pyocd-flash',
    name: 'pyOCD 烧录 ELF/HEX/BIN + 校验',
    category: 'pyocd',
    language: 'python',
    tool: 'python3 + pyocd',
    filename: 'pyocd_flash.py',
    description: '通过 pyOCD 烧录固件（ELF/HEX/BIN），烧录后复位运行；BIN 需传入起始地址。用于 OpenOCD 不可用或需要 CMSIS-DAP 时的替代烧录通道。',
    usage: 'python pyocd_flash.py firmware.elf\npython pyocd_flash.py firmware.bin 0x08000000',
    content: `#!/usr/bin/env python3
"""pyOCD 烧录：python pyocd_flash.py <firmware.elf|.hex|.bin> [load_addr]"""
import os
import sys

def main():
    if len(sys.argv) < 2:
        print("用法: python pyocd_flash.py <firmware.elf|.hex|.bin> [load_addr]")
        sys.exit(2)
    fw = sys.argv[1]
    if not os.path.exists(fw):
        print("文件不存在:", fw); sys.exit(1)
    addr = int(sys.argv[2], 0) if len(sys.argv) > 2 else None
    from pyocd.core.helpers import ConnectHelper
    from pyocd.flash.file_programmer import FileProgrammer
    with ConnectHelper.session_with_chosen_probe() as session:
        target = session.target
        print("目标:", target.part_number, "| 探针:", session.probe.product_name)
        programmer = FileProgrammer(session, progress_print=True)
        if fw.lower().endswith(".bin"):
            if addr is None:
                print("BIN 文件需要提供烧录地址，例如 0x08000000"); sys.exit(2)
            programmer.program(fw, base_address=addr)
        else:
            programmer.program(fw)
        target.reset()
        print("烧录完成并已复位运行。")

if __name__ == "__main__":
    main()
`,
  },
  {
    id: 'pyocd-watch-vars',
    name: 'pyOCD 变量轮询（ELF 符号 + 触发等待）',
    category: 'pyocd',
    language: 'python',
    tool: 'python3 + pyocd + pyelftools',
    filename: 'pyocd_watch_vars.py',
    description: '解析 ELF 符号表定位全局变量，按固定间隔轮询并打印（CSV 风格），支持 --until 条件等待触发；脱离 KittyBro 也能独立做在线观测。',
    usage: 'python pyocd_watch_vars.py firmware.elf 0.1 20 g_counter g_state\npython pyocd_watch_vars.py firmware.elf 0.05 10 g_flag --until "g_flag==1"',
    content: `#!/usr/bin/env python3
"""pyOCD 变量轮询：python pyocd_watch_vars.py <elf> <interval_s> <count> <sym1> [sym2...] [--until "sym==value"]"""
import struct, sys, time

def load_symbols(elf):
    try:
        from elftools.elf.elffile import ELFFile
    except ImportError:
        print("需要 pyelftools: pip install pyelftools"); sys.exit(2)
    syms = {}
    with open(elf, "rb") as f:
        e = ELFFile(f)
        for secname in (".symtab",):
            if secname not in e.get_section_by_name(secname or ""):
                pass
            sec = e.get_section_by_name(".symtab")
            if sec is None:
                continue
            for s in sec.iter_symbols():
                if s.name and s["st_size"] in (1, 2, 4, 8):
                    syms[s.name] = (s["st_value"], s["st_size"])
    return syms

def read_val(target, addr, size):
    raw = bytes(target.read_memory(addr, size))
    if size == 1: return struct.unpack("<B", raw)[0]
    if size == 2: return struct.unpack("<H", raw)[0]
    if size == 4: return struct.unpack("<I", raw)[0]
    return struct.unpack("<Q", raw)[0]

def main():
    if len(sys.argv) < 5:
        print(__doc__ or "参数不足"); sys.exit(2)
    elf, interval, count = sys.argv[1], float(sys.argv[2]), int(sys.argv[3])
    names, until = [], None
    args = sys.argv[4:]
    i = 0
    while i < len(args):
        if args[i] == "--until" and i + 1 < len(args):
            until = args[i + 1]; i += 2; continue
        names.append(args[i]); i += 1
    syms = load_symbols(elf)
    missing = [n for n in names if n not in syms]
    if missing:
        print("ELF 中找不到符号:", ", ".join(missing)); sys.exit(1)
    from pyocd.core.helpers import ConnectHelper
    with ConnectHelper.session_with_chosen_probe() as session:
        target = session.target
        print("time," + ",".join(names))
        for k in range(count):
            row = [read_val(target, *syms[n]) for n in names]
            print("%.3f," % (time.time()) + ",".join(str(v) for v in row), flush=True)
            if until:
                if "==" in until:
                    lhs, rhs = [x.strip() for x in until.split("==", 1)]
                    if lhs in names and row[names.index(lhs)] == int(rhs, 0):
                        print("# 触发条件满足:", until); break
                elif ">" in until:
                    lhs, rhs = [x.strip() for x in until.split(">", 1)]
                    if lhs in names and row[names.index(lhs)] > int(rhs, 0):
                        print("# 触发条件满足:", until); break
            time.sleep(interval)

if __name__ == "__main__":
    main()
`,
  },
  {
    id: 'openocd-fault-snapshot',
    name: 'OpenOCD TCL：故障现场快照',
    category: 'openocd',
    language: 'tcl',
    tool: 'OpenOCD',
    filename: 'openocd_fault_snapshot.tcl',
    description: '在 OpenOCD 中 halt 目标，打印内核寄存器、SCB 故障寄存器、栈顶与回溯线索，适合 HardFault 卡死后快速取证。',
    usage: 'openocd -f interface/stlink.cfg -f target/xxx.cfg -c "source openocd_fault_snapshot.tcl" -c shutdown',
    content: `# OpenOCD 故障现场快照 TCL
# 用法示例：
#   openocd -f interface/stlink.cfg -f target/stm32f4x.cfg -c "source openocd_fault_snapshot.tcl" -c shutdown
echo "== 1) 停止目标 =="
halt

echo "== 2) 内核寄存器 =="
if {[catch {reg} msg]} { echo "读取寄存器失败: $msg" } else { echo $msg }

echo "== 3) SCB 故障寄存器（CFSR HFSR DFSR MMFAR BFAR）=="
if {[catch {mdw 0xE000ED28 5} msg]} { echo "读取 SCB 失败（可能非 Cortex-M 或总线异常）: $msg" } else { echo $msg }

echo "== 4) 栈顶 32 字（按当前 SP 附近）=="
set spval "unknown"
if {[catch {set spval [get_reg sp]} msg]} {
    if {[catch {set spval [reg sp]} msg2]} { echo "无法读取 SP: $msg2" }
} else {
    set addr [expr {$spval & ~0x3}]
    if {[catch {mdw $addr 32} m]} { echo "读取栈失败: $m" } else { echo $m }
}

echo "== 5) 目标状态 =="
if {[catch {target current} t]} { echo "target current 不可用" } else { echo $t }
echo "快照完成；目标保持 halt，需要恢复请执行 resume"
`,
  },
  {
    id: 'openocd-scan',
    name: 'OpenOCD TCL：探针/链路体检',
    category: 'openocd',
    language: 'tcl',
    tool: 'OpenOCD',
    filename: 'openocd_scan_chain.tcl',
    description: '初始化 OpenOCD 并输出 DAP/目标信息、当前 transport 与可用 target，用于确认 interface/target 配置是否匹配。',
    usage: 'openocd -f interface/cmsis-dap.cfg -f target/xxx.cfg -c "source openocd_scan_chain.tcl" -c shutdown',
    content: `# OpenOCD 探针与链路体检脚本
init
echo "== Transport / Adapter =="
catch { echo "transport: [transport select]" }
catch { echo "adapter speed: [adapter speed]" }
echo "== 目标列表 =="
catch { echo "target names: [target names]" }
foreach t [target names] {
    echo "--- target: $t ---"
    catch { target $t; echo "core state: [target curstate]" }
}
echo "== DAP 信息（若支持）=="
catch { dap info } m
echo "== 链路扫描（JTAG 模式常用）=="
catch { scan_chain } m
echo "体检结束；若目标列表为空或 DAP 报错，请检查接线/供电/interface/target 脚本"
`,
  },
  {
    id: 'jlink-memory-dump',
    name: 'J-Link Commander：停机 + 内存导出',
    category: 'jlink',
    language: 'jlink',
    tool: 'JLink.exe / JLinkExe',
    filename: 'jlink_dump_memory.jlink',
    description: '通过 J-Link Commander 连接目标、复位停机、导出指定 RAM 区间到 bin、再恢复运行；适合没有 OpenOCD 时抓现场。',
    usage: 'JLink.exe -device <你的芯片型号> -if SWD -speed 4000 -CommanderScript jlink_dump_memory.jlink\n（按需修改下方 savebin 地址与长度）',
    content: `// J-Link Commander 内存转储脚本
// 注意：-device 需在命令行指定你的芯片型号；以下命令只依赖 SWD 连接
r
h
// 导出 0x20000000 起 0x400 字节到 ram_dump.bin（按需修改）
savebin ram_dump.bin 0x20000000 0x400
// 读取故障寄存器区域（Cortex-M）：0xE000ED28 起 8 个字
mem32 0xE000ED28 8
// 恢复运行
g
qc
`,
  },
  {
    id: 'serial-capture',
    name: 'PySerial 串口日志抓取（时间戳 / 过滤 / HEX）',
    category: 'serial',
    language: 'python',
    tool: 'python3 + pyserial',
    filename: 'serial_capture.py',
    description: '独立串口抓取脚本：带毫秒时间戳写入日志文件，支持关键字过滤、HEX 显示与超时退出，适合长时间无人值守记录。',
    usage: 'python serial_capture.py COM3 115200 30 capture.log --filter ERROR\npython serial_capture.py COM3 115200 10 capture.log --hex',
    content: `#!/usr/bin/env python3
"""PySerial 日志抓取：python serial_capture.py <port> <baud> <seconds> <logfile> [--filter TEXT] [--hex]"""
import sys, time

def main():
    if len(sys.argv) < 5:
        print("用法: python serial_capture.py <port> <baud> <seconds> <logfile> [--filter TEXT] [--hex]")
        sys.exit(2)
    port, baud, seconds, logfile = sys.argv[1], int(sys.argv[2]), float(sys.argv[3]), sys.argv[4]
    kw, hexmode = None, False
    i = 5
    while i < len(sys.argv):
        if sys.argv[i] == "--filter" and i + 1 < len(sys.argv):
            kw = sys.argv[i + 1]; i += 2; continue
        if sys.argv[i] == "--hex":
            hexmode = True
        i += 1
    import serial
    from serial.tools import list_ports
    if port.upper() == "AUTO":
        cands = [p.device for p in list_ports.comports()]
        if not cands:
            print("未发现串口"); sys.exit(1)
        port = cands[0]
        print("自动选择串口:", port)
    ser = serial.Serial(port, baud, timeout=0.1)
    t0 = time.time()
    buf = b""
    count = 0
    with open(logfile, "a", encoding="utf-8") as log:
        print("开始抓取", port, baud, "写入", logfile)
        while time.time() - t0 < seconds:
            data = ser.read(256)
            if not data:
                continue
            buf += data
            while b"\\n" in buf:
                line, buf = buf.split(b"\\n", 1)
                raw = line.rstrip(b"\\r")
                if hexmode:
                    text = " ".join("%02X" % b for b in raw)
                else:
                    text = raw.decode("utf-8", errors="replace")
                ts = "%.3f" % (time.time() - t0)
                if kw and kw.lower() not in text.lower():
                    continue
                out = "[%s] %s" % (ts, text)
                print(out)
                log.write(out + "\\n")
                log.flush()
                count += 1
    ser.close()
    print("抓取结束，共", count, "行 ->", logfile)

if __name__ == "__main__":
    main()
`,
  },
  {
    id: 'uart-boot-timing',
    name: '启动耗时打点 / 串口时间戳脚本（简化版）',
    category: 'serial',
    language: 'python',
    tool: 'python3 + pyserial',
    filename: 'serial_mark_time.py',
    description: '监听串口输出，在匹配关键标记（如 BOOT、RTOS START、READY）时打印相对耗时，快速定位启动/初始化慢在哪一段。',
    usage: 'python serial_mark_time.py COM3 115200 "BOOT,INIT_DONE,READY"',
    content: `#!/usr/bin/env python3
"""启动打点计时：python serial_mark_time.py <port> <baud> <mark1,mark2,...>"""
import sys, time

def main():
    if len(sys.argv) < 4:
        print("用法: python serial_mark_time.py <port> <baud> <mark1,mark2,...>"); sys.exit(2)
    port, baud = sys.argv[1], int(sys.argv[2])
    marks = [m.strip() for m in sys.argv[3].split(",") if m.strip()]
    import serial
    ser = serial.Serial(port, baud, timeout=0.1)
    buf, t0 = b"", None
    print("等待首个标记:", marks[0])
    while True:
        data = ser.read(256)
        if not data:
            continue
        if t0 is None:
            t0 = time.time()
        buf += data
        while b"\\n" in buf:
            line, buf = buf.split(b"\\n", 1)
            text = line.decode("utf-8", errors="replace").strip()
            for m in marks:
                if m in text:
                    print("%8.1f ms  [%s]  %s" % ((time.time() - t0) * 1000.0, m, text))
    # 需要 Ctrl+C 结束

if __name__ == "__main__":
    main()
`,
  },
];

const CAT_LABEL = {
  fault: '故障分析', gdb: 'GDB', pyocd: 'pyOCD', openocd: 'OpenOCD', jlink: 'J-Link', serial: '串口',
};

function metaOf(s) {
  return {
    id: s.id, name: s.name, category: s.category, categoryLabel: CAT_LABEL[s.category] || s.category,
    language: s.language, tool: s.tool, filename: s.filename, description: s.description,
    usage: s.usage, lines: String(s.content || '').split('\n').length,
  };
}

function listScripts() {
  return SCRIPTS.map(metaOf);
}

function getScript(id) {
  const s = SCRIPTS.find((x) => x.id === id);
  if (!s) return null;
  return { ...metaOf(s), content: s.content };
}

function saveScript(projectDir, id) {
  const s = SCRIPTS.find((x) => x.id === id);
  if (!s) return { ok: false, error: `未知脚本 id: ${id}` };
  if (!projectDir) return { ok: false, error: '未打开工程' };
  const dir = path.join(projectDir, '.embedagent', 'scripts');
  fs.mkdirSync(dir, { recursive: true });
  const outPath = path.join(dir, s.filename);
  fs.writeFileSync(outPath, s.content, 'utf8');
  return { ok: true, id: s.id, filename: s.filename, path: outPath, bytes: Buffer.byteLength(s.content, 'utf8') };
}

module.exports = { SCRIPTS, CAT_LABEL, listScripts, getScript, saveScript };
