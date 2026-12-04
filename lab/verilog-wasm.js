// verilog-wasm.js — run Verilog entirely in the browser, no server.
//
// Wraps the WebAssembly build of Icarus Verilog (ivlpp -> ivl -> vvp) and
// generates testbenches for two board-flavoured modes:
//
//   comb()  : exhaustive sweep of every input combination -> truth table
//   seq()   : N clock cycles, with the board's keys driven by a per-cycle
//             pattern, so the page can step it edge by edge
//
// Returns data only; the page owns the visuals.

const VerilogWasm = (() => {
  let ready = null;
  let ivlppInit, ivlInit, vvpInit;

  const IVL_CONF = (gen) => `basedir:/
module:system.vpi
generation:${gen}
generation:no-specify
out:/out.vvp
iwidth:32
widthcap:65536
functor:cprop
functor:nodangle
flag:DLL=vvp.tgt
`;

  async function load() {
    if (ready) return ready;
    ready = (async () => {
      const [a, b, c] = await Promise.all([
        import("./wasm/ivlpp.js"),
        import("./wasm/ivl.js"),
        import("./wasm/vvp.js"),
      ]);
      ivlppInit = a.default;
      ivlInit = b.default;
      vvpInit = c.default;
      return true;
    })();
    return ready;
  }

  // ---------------------------------------------------------------- parsing ---

  const PORT_RE =
    /(input|output|inout)\s+(?:(wire|reg|logic|signed)\s+)*(\[[^\]]+\]\s*)?([A-Za-z_]\w*)/i;

  const stripComments = (s) =>
    s.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, "");

  function findModules(src) {
    const out = [];
    const re = /\bmodule\s+([A-Za-z_]\w*)/g;
    let m;
    while ((m = re.exec(src))) {
      const start = m.index + m[0].length;
      const end = src.indexOf(";", start);
      if (end === -1) continue;
      out.push({
        name: m[1],
        header: src.slice(start, end),
        region: src.slice(m.index, end),
      });
    }
    return out;
  }

  function parsePorts(src) {
    const clean = stripComments(src);
    const mods = findModules(clean);
    if (!mods.length) return { name: null, ports: [] };
    const chosen = mods.find((m) => m.name === "top") || mods[mods.length - 1];

    const ports = [];
    let lastDir = "input";
    let lastWidth = 1;
    for (const chunk of chosen.header.split(",")) {
      const c = chunk.trim();
      if (!c) continue;
      const m = PORT_RE.exec(c);
      if (m) {
        lastDir = m[1].toLowerCase();
        lastWidth = 1;
        const bits = /\[(\d+):(\d+)\]/.exec(m[3] || "");
        if (bits) lastWidth = Math.abs(+bits[1] - +bits[2]) + 1;
        ports.push({ dir: lastDir, name: m[4], width: lastWidth });
        continue;
      }
      const bare = /^([A-Za-z_]\w*)\s*$/.exec(c);
      if (bare) {
        ports.push({ dir: lastDir, name: bare[1], width: lastWidth });
        continue;
      }
      const dot = /^\.([A-Za-z_]\w*)/.exec(c);
      if (dot) ports.push({ dir: lastDir, name: dot[1], width: lastWidth });
    }
    return { name: chosen.name, ports };
  }

  function parseParams(src) {
    const clean = stripComments(src);
    const mods = findModules(clean);
    if (!mods.length) return {};
    const chosen = mods.find((m) => m.name === "top") || mods[mods.length - 1];
    const out = {};
    const re = /parameter\s+(?:integer\s+)?(\w+)\s*=\s*([^,;)\n]+)/g;
    let m;
    while ((m = re.exec(chosen.region || ""))) out[m[1]] = "integer";
    return out;
  }

  const CLK_NAMES = new Set(["clk", "clock", "clk_in", "clk_i", "sysclk"]);
  const RST_NAMES = new Set(["rst", "reset", "rst_n", "reset_n", "gamereset", "game_reset"]);
  const KEY_RE = /button|btn|key|switch|sw/i;

  const isClk = (n) => {
    const s = n.toLowerCase();
    return CLK_NAMES.has(s) || /(^|_)clk($|_)|clock/.test(s);
  };

  function classify(ports) {
    const ins = ports.filter((p) => p.dir === "input");
    const outs = ports.filter((p) => p.dir === "output");
    const clk = ins.find((p) => isClk(p.name)) || null;
    const rst = ins.find((p) => RST_NAMES.has(p.name.toLowerCase())) || null;
    const data = ins.filter((p) => p !== clk && p !== rst);
    return { clk, rst, data, outs };
  }

  const vrange = (w) => (w > 1 ? `[${w - 1}:0] ` : "");

  // ------------------------------------------------------------- testbench ---

  function buildCombTb(top, data, outs) {
    const decls = [], conns = [], drive = [], order = [];
    let total = 0;

    for (const p of data) {
      decls.push(`  reg  ${vrange(p.width)}${p.name};`);
      conns.push(`.${p.name}(${p.name})`);
      total += p.width;
    }
    for (const p of outs) {
      decls.push(`  wire ${vrange(p.width)}${p.name};`);
      conns.push(`.${p.name}(${p.name})`);
    }
    if (total > 12) total = 12;

    // keys are active LOW on this board: drive ~k so rows read in pressed order
    let cursor = 0;
    for (const p of data) {
      const w = p.width;
      const inverted = KEY_RE.test(p.name) || p.name.toLowerCase().endsWith("_n");
      const expr = inverted
        ? (cursor === 0 ? "~k" : `(~k) >> ${cursor}`)
        : (cursor === 0 ? "k" : `k >> ${cursor}`);
      drive.push(`      ${p.name} = ${expr};`);
      order.push(inverted ? `((~${p.name}) & ${2 ** w - 1})` : p.name);
      cursor += w;
    }

    const all = [...order, ...outs.map((p) => p.name)];
    const fmt = all.map(() => "%0d").join(" ");
    const hdr = [...data.map((p) => p.name), ...outs.map((p) => p.name)].join(" ");

    return `\`timescale 1ns/1ps
module auto_tb;
${decls.join("\n")}
  integer k;
  ${top} uut (${conns.join(", ")});

  initial begin
    $display("HDR ${hdr}");
    for (k = 0; k < ${2 ** total}; k = k + 1) begin
${drive.join("\n")}
      #10;
      $display("ROW ${fmt}", ${all.join(", ")});
    end
    $finish;
  end
endmodule
`;
  }

  // per-cycle key pattern is passed in as a packed integer vector
  function buildSeqTb(top, clk, rst, data, outs, cycles, params, keyPorts, keyPattern) {
    const decls = [`  reg  ${vrange(clk.width)}${clk.name} = 0;`];
    const conns = [`.${clk.name}(${clk.name})`];

    if (rst) {
      decls.push(`  reg  ${vrange(rst.width)}${rst.name} = 1;`);
      conns.push(`.${rst.name}(${rst.name})`);
    }
    for (const p of data) {
      // keys idle HIGH on this board; everything else starts at 0
      const idleHigh = KEY_RE.test(p.name);
      decls.push(
        `  reg  ${vrange(p.width)}${p.name} = ${
          idleHigh ? `${p.width}'b${"1".repeat(p.width)}` : "0"
        };`
      );
      conns.push(`.${p.name}(${p.name})`);
    }
    for (const p of outs) {
      decls.push(`  wire ${vrange(p.width)}${p.name};`);
      conns.push(`.${p.name}(${p.name})`);
    }

    // shrink obvious 50 MHz dividers so state changes are visible
    const overrides = [];
    for (const [name, kind] of Object.entries(params || {})) {
      if (kind === "integer" && /HALF|LIMIT|STEP|PERIOD|DIV|CNT|TICK|SPEED|FREQ|TIME/i.test(name)) {
        overrides.push(`.${name}(12)`);
      }
    }
    const paramStr = overrides.length ? `#(${overrides.join(", ")})` : "";

    const args = outs.map((p) => p.name).join(", ");
    const fmt = outs.map(() => "%0d").join(" ");
    const hdr = outs.map((p) => p.name).join(" ");

    // One bit per key per cycle, packed into a single reg so the testbench can
    // drive the keys cycle by cycle without needing a stimulus file.
    const keyTotal = keyPorts.reduce((a, p) => a + p.width, 0);
    const vecLen = Math.max(cycles * keyTotal, 1);

    // build the per-cycle key assignment: unpack this cycle's slice of `keys`
    let keyApply = "";
    if (keyPorts.length) {
      let consumed = 0;
      for (const p of keyPorts) {
        // keys are packed MSB-first: cycle i occupies bits
        // [vecLen-1-i*keyTotal-consumed -: p.width]
        const base = `(${vecLen - 1 - consumed} - i * ${keyTotal})`;
        const slice = p.width === 1 ? `keys[${base}]` : `keys[${base} -: ${p.width}]`;
        keyApply += `      ${p.name} = ~((${slice}));\n`;
        consumed += p.width;
      }
    }

    return `\`timescale 1ns/1ps
module auto_tb;
${decls.join("\n")}
  integer i;
  ${top} ${paramStr} uut (${conns.join(", ")});

  // per-cycle key states (1 = pressed), packed MSB-first
  reg [${vecLen - 1}:0] keys = ${vecLen}'b${keyPattern};

  always #5 ${clk.name} = ~${clk.name};

  initial begin
    $display("HDR ${hdr}");
    @(negedge ${clk.name});
    @(negedge ${clk.name});
    ${rst ? `${rst.name} = 0;` : ";"}
    for (i = 0; i < ${cycles}; i = i + 1) begin
${keyApply}      @(negedge ${clk.name});
      $display("ROW ${fmt}", ${args});
    end
    $finish;
  end
endmodule
`;
  }

  // ----------------------------------------------------------- the engine ---

  async function runStages(dutSrc, tbSrc) {
    await load();

    const ppCode = [];
    const pp = await ivlppInit({ print: (s) => ppCode.push(s), printErr: () => {} });
    pp.FS.writeFile("/dut.v", dutSrc);
    pp.FS.writeFile("/auto_tb.v", tbSrc);
    pp.callMain(["-L", "/dut.v", "/auto_tb.v"]);
    const preprocessed = ppCode.join("\n") + "\n";

    const cErr = [];
    const ivl = await ivlInit({ print: () => {}, printErr: (s) => cErr.push(s) });
    ivl.FS.writeFile("/ivl.conf", IVL_CONF("2005"));
    ivl.FS.writeFile("/src.v", preprocessed);
    ivl.callMain(["-C/ivl.conf", "--", "/src.v"]);

    let vvp = null;
    try {
      vvp = ivl.FS.readFile("/out.vvp");
    } catch (e) {
      /* nothing produced */
    }
    if (!vvp || !vvp.length) {
      return {
        ok: false,
        stage: "compile",
        error: cErr.join("\n").trim() || "compile failed",
      };
    }

    const outLines = [];
    const vvpMod = await vvpInit({
      print: (s) => outLines.push(s),
      printErr: (s) => outLines.push(s),
    });
    vvpMod.FS.writeFile("/sim.vvp", vvp);
    vvpMod.callMain(["/sim.vvp"]);
    return { ok: true, log: outLines.join("\n") };
  }

  function parseRows(log) {
    const rows = [], header = [];
    for (const raw of log.split("\n")) {
      const line = raw.trim();
      if (line.startsWith("HDR ")) {
        header.push(...line.slice(4).split(/\s+/).filter(Boolean));
      } else if (line.startsWith("ROW ")) {
        const vals = line.slice(4).split(/\s+/).filter((x) => /^-?\d+$/.test(x)).map(Number);
        if (vals.length) rows.push(vals);
      }
    }
    return { rows, header };
  }

  const headerize = (src) => (/`timescale/.test(src) ? src : "`timescale 1ns/1ps\n" + src);

  // ------------------------------------------------------------- public API --

  async function comb(source) {
    const { name, ports } = parsePorts(source);
    if (!ports.length) return { ok: false, error: "No module with input/output ports found." };
    const { clk, rst, data, outs } = classify(ports);
    if (clk) return { ok: false, error: "This design has a clock — use step mode." };
    if (!outs.length) return { ok: false, error: "The module has no outputs." };

    const res = await runStages(headerize(source), buildCombTb(name, data, outs));
    if (!res.ok) return res;

    const { rows, header } = parseRows(res.log);
    if (!rows.length) return { ok: false, stage: "run", error: res.log.slice(0, 2000) };

    return {
      ok: true,
      mode: "comb",
      module: name,
      header,
      rows: rows.slice(0, 256),
      ports,
      ...pickLed(outs, rows),
    };
  }

  function pickLed(outs, rows) {
    // Rows are [inputs..., outputs...], so an output's column is offset by the
    // number of input columns — not simply its index among the outputs.
    const ledIdx = (() => {
      const named = outs.findIndex((p) => /led/i.test(p.name));
      if (named >= 0) return named;
      let best = 0;
      outs.forEach((p, i) => {
        if (p.width > outs[best].width) best = i;
      });
      return best;
    })();
    const outOffset = rows.length ? rows[0].length - outs.length : 0;
    return {
      led: rows.map((r) => r[outOffset + ledIdx]),
      ledBits: outs[ledIdx] ? outs[ledIdx].width : 5,
      ledName: outs[ledIdx] ? outs[ledIdx].name : "out",
      ledCol: outOffset + ledIdx,
    };
  }

  // keysPressed: array of bitmasks, one per cycle (1 = pressed)
  async function seq(source, opts) {
    const o = opts || {};
    const cycles = Math.max(1, Math.min(o.cycles || 120, 400));
    const { name, ports } = parsePorts(source);
    if (!ports.length) return { ok: false, error: "No module with input/output ports found." };

    const { clk, rst, data, outs } = classify(ports);
    if (!clk) return { ok: false, error: "This design has no clock — use the truth table." };
    if (!outs.length) return { ok: false, error: "The module has no outputs." };

    const keys = data.filter((p) => KEY_RE.test(p.name));
    const others = data.filter((p) => !KEY_RE.test(p.name));
    if (others.length) {
      // non-key inputs (e.g. a mode bus) start at 0 and stay there
    }

    const pressed = Array.isArray(o.keysPressed) ? o.keysPressed : [];
    const pattern = buildKeyPattern(keys, cycles, pressed);

    const tb = buildSeqTb(
      name, clk, rst, data, outs, cycles,
      parseParams(source), keys, pattern
    );

    const res = await runStages(headerize(source), tb);
    if (!res.ok) return res;

    const { rows, header } = parseRows(res.log);
    if (!rows.length) return { ok: false, stage: "run", error: res.log.slice(0, 2000) };

    return {
      ok: true,
      mode: "seq",
      module: name,
      header,
      rows,
      ports,
      keys: keys.map((k) => k.name),
      cycles: rows.length,
      ...pickLed(outs, rows),
    };
  }

  // one bit per key per cycle, packed MSB-first
  function buildKeyPattern(keys, cycles, pressed) {
    const total = keys.reduce((a, p) => a + p.width, 0);
    if (!total) return "0";
    let bits = "";
    for (let i = 0; i < cycles; i++) {
      const mask = pressed[i] || 0;
      for (const k of keys) {
        for (let b = k.width - 1; b >= 0; b--) {
          const global = keys.indexOf(k) * k.width + b;
          bits += (mask >> global) & 1;
        }
      }
    }
    return bits.length ? bits : "0";
  }

  return { comb, seq, load, parsePorts, classify, parseParams };
})();

if (typeof window !== "undefined") window.VerilogWasm = VerilogWasm;
export default VerilogWasm;
