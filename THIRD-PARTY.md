# Third-party notices

This project bundles two pieces of third-party software. Their licences are
reproduced or referenced here and must travel with any redistribution.

## Icarus Verilog — GPL-2.0

`lab/wasm/ivl.*`, `lab/wasm/ivlpp.*`, `lab/wasm/vvp.*`

The WebAssembly build of Icarus Verilog, taken from
[VeriSim](https://github.com/senolgulgonul/verisim), which compiles upstream
Icarus Verilog (commit `c7530db`, version 14.0 devel) with Emscripten.

Icarus Verilog is free software under the GNU General Public License version 2.
The full licence text is at `lab/wasm/LICENSE-iverilog-gpl2.txt`.

Upstream: <https://github.com/steveicarus/iverilog>

Because these binaries are GPL-2.0, any distribution that includes them must
honour the GPL-2.0 — in particular, recipients must be able to obtain the
corresponding source. The upstream Icarus Verilog source and the WebAssembly
port's build scripts satisfy that requirement.

## CodeMirror 5 — MIT

`lab/cm/*`

Copyright (C) by Marijn Haverbeke and others.
Licensed under the MIT License: <https://codemirror.net/LICENSE>
