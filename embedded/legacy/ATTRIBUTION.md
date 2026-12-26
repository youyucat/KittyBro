# Embedded legacy modules

These pure Node.js modules were copied from the previous KittyBro
`v0.1.0-beta.1` workspace (`embedagent/electron/lib/`) to restore static
embedded-engineering capabilities in the Tauri rewrite:

- `chips.cjs`: MCU family / documentation / debug hints
- `svd.cjs`: CMSIS-SVD and CMSIS header register parsing
- `elf.cjs`: ELF32 parsing, linker/map helpers, symbol lookup
- `fault.cjs`: Cortex-M CFSR / HFSR / DFSR / SHCSR decoding
- `calc.cjs`: UART / CAN / timer peripheral calculations
- `staticcheck.cjs`: deterministic source static checks
- `boardconfig.cjs`: CubeMX `.ioc` / Zephyr DTS / SysConfig parsing
- `numexpr.cjs`: integer/size expression helpers
- `project.cjs`, `git.cjs`, `builddiag.cjs`, `buildfacts.cjs`, `configaudit.cjs`: legacy project detection/store and build/diagnostic helpers needed by static tool factories
- `tools-embedded.cjs`, `tools-deep.cjs`, `registry.cjs`: legacy static embedded/deep tools adapted through a compatibility registry; build/probe stubs return explicit errors instead of fabricating results
- `tools-toolchain.cjs`, `probe.cjs`, `ioc.cjs`, `schematic.cjs`, `tools-firmware.cjs`, `facts.cjs`, `tools-build.cjs`: legacy toolchain/firmware/build inspection helpers adapted for read-only diagnostics; writing tools remain blocked until managed-worktree integration
- `tools-semantic.cjs`, `semindex/*`: legacy semantic query/impact/active-implementation tools; adapted so index cache is written to user data rather than the project tree and honest regex fallback is marked low confidence when clangd/compile_commands are unavailable

The original project is MIT-licensed. No legacy Electron IPC, process
launching, filesystem-write, or hardware-access code is included here.
The sidecar exposes only JSON request/response static analysis commands.
