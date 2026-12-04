#!/usr/bin/env python3
"""Local simulator service for the virtual AXPZ7010 lab.

The page cannot compile Verilog on its own, so this tiny stdlib-only server
does the work: it receives the code you pasted, generates the right testbench
for its ports, runs Icarus Verilog, and returns the results as JSON.

    python lab/server.py          -> http://127.0.0.1:8765

No third-party packages. Requires oss-cad-suite (iverilog/vvp) and a C-free
environment; paths are resolved relative to this file.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
TOOLS = HERE.parent.parent / "tools" / "oss-cad-suite" / "bin"
if not TOOLS.exists():
    TOOLS = Path.home() / "tools" / "oss-cad-suite" / "bin"

IVERILOG = str(TOOLS / "iverilog.exe")
VVP = str(TOOLS / "vvp.exe")

# ---------------------------------------------------------------- parsing ---

PORT_RE = re.compile(
    r"(?P<dir>input|output|inout)\s+"
    r"(?:(?P<kind>wire|reg|logic|signed)\s+)*"
    r"(?P<range>\[[^\]]+\]\s*)?"
    r"(?P<name>[A-Za-z_]\w*)",
    re.I,
)


def strip_comments(src: str) -> str:
    src = re.sub(r"/\*.*?\*/", " ", src, flags=re.S)
    src = re.sub(r"//[^\n]*", "", src)
    return src


def find_modules(src: str):
    """Return [(name, header_text)] for every module in the file."""
    out = []
    for m in re.finditer(r"\bmodule\s+([A-Za-z_]\w*)", src):
        name = m.group(1)
        start = m.end()
        end = src.find(";", start)
        if end == -1:
            continue
        out.append((name, src[start:end]))
    return out


def parse_ports(src: str):
    """Parse the port list of the module named 'top', else the last module."""
    clean = strip_comments(src)
    mods = find_modules(clean)
    if not mods:
        return None, []

    chosen = None
    for name, header in mods:
        if name == "top":
            chosen = (name, header)
    if chosen is None:
        chosen = mods[-1]

    name, header = chosen
    ports = []
    # A declaration can carry several names: "input [3:0] a, b, c".
    # A bare name with no direction inherits the previous direction.
    last_dir, last_width = "input", 1
    for chunk in header.split(","):
        chunk = chunk.strip()
        if not chunk:
            continue
        m = PORT_RE.search(chunk)
        if m:
            last_dir = m.group("dir").lower()
            rng = m.group("range") or ""
            last_width = 1
            bits = re.findall(r"\[(\d+):(\d+)\]", rng)
            if bits:
                a, b = int(bits[0][0]), int(bits[0][1])
                last_width = abs(a - b) + 1
            ports.append({"dir": last_dir, "name": m.group("name"), "width": last_width})
            continue

        # no direction keyword: either ".name(expr)" style or a bare inherited name
        bare = re.match(r"^([A-Za-z_]\w*)\s*$", chunk)
        if bare:
            ports.append({"dir": last_dir, "name": bare.group(1), "width": last_width})
            continue
        dot = re.match(r"^\.([A-Za-z_]\w*)", chunk)
        if dot:
            ports.append({"dir": last_dir, "name": dot.group(1), "width": last_width})
    return name, ports


CLK_NAMES = {"clk", "clock", "clk_in", "clk_i", "sysclk"}
RST_NAMES = {"rst", "reset", "rst_n", "reset_n", "gamereset", "game_reset"}


def classify(ports):
    ins = [p for p in ports if p["dir"] == "input"]
    outs = [p for p in ports if p["dir"] == "output"]
    clk = next((p for p in ins if p["name"].lower() in CLK_NAMES), None)
    rst = next((p for p in ins if p["name"].lower() in RST_NAMES), None)
    data_in = [p for p in ins if p is not clk and p is not rst]
    return clk, rst, data_in, outs


# ------------------------------------------------------------- testbench ---


def vrange(width: int) -> str:
    return f"[{width - 1}:0] " if width > 1 else ""


def build_comb_tb(top: str, ports, data_in, outs, cycles: int) -> str:
    """Exhaustive sweep of every input combination."""
    decls, conns, drive, prints = [], [], [], []

    for p in data_in:
        decls.append(f"  reg  {vrange(p['width'])}{p['name']};")
        conns.append(f".{p['name']}({p['name']})")
    for p in outs:
        decls.append(f"  wire {vrange(p['width'])}{p['name']};")
        conns.append(f".{p['name']}({p['name']})")

    total_bits = sum(p["width"] for p in data_in)
    if total_bits > 12:
        total_bits = 12          # keep the table readable

    # A bus named 'button' holds ACTIVE-LOW keys, so drive ~k instead: the table
    # then reads in pressed-key order (0000 = nothing pressed), like the bench sheet.
    drive, fmt_order = [], []
    cursor = 0
    for p in data_in:
        w = p["width"]
        inverted = p["name"].lower().startswith("button") or p["name"].lower().endswith("_n")
        expr = f"~k" if cursor == 0 else f"(~k) >> {cursor}"
        if not inverted:
            expr = "k" if cursor == 0 else f"k >> {cursor}"
        drive.append(f"            {p['name']} = {expr};")
        # report the pressed (logical) value back, not the pin value
        fmt_order.append(f"(~{p['name']}) & {2 ** w - 1}" if inverted else p["name"])
        cursor += w

    fmt = " ".join(["%0d"] * (len(data_in) + len(outs)))
    hdr = " ".join([p["name"] for p in data_in] + [p["name"] for p in outs])
    args = ", ".join(fmt_order + [p["name"] for p in outs])

    return f"""`timescale 1ns/1ps
module auto_tb;
{chr(10).join(decls)}
  integer k;
  {top} uut ({", ".join(conns)});

  initial begin
    $display("HDR {hdr}");
    // ROW <inputs in decimal> <outputs in decimal>
    for (k = 0; k < {2 ** total_bits}; k = k + 1) begin
{chr(10).join(drive)}
      #10;
      $display("ROW {fmt}", {args});
    end
    $finish;
  end
endmodule
"""


def build_seq_tb(top: str, ports, clk, rst, data_in, outs, cycles: int) -> str:
    """Clock it, hold reset briefly, then report the outputs every cycle."""
    decls = [f"  reg  {vrange(clk['width'])}{clk['name']} = 0;"]
    conns = [f".{clk['name']}({clk['name']})"]

    if rst:
        decls.append(f"  reg  {vrange(rst['width'])}{rst['name']} = 1;")
        conns.append(f".{rst['name']}({rst['name']})")
    for p in data_in:
        decls.append(f"  reg  {vrange(p['width'])}{p['name']} = 0;")
        conns.append(f".{p['name']}({p['name']})")
    for p in outs:
        decls.append(f"  wire {vrange(p['width'])}{p['name']};")
        conns.append(f".{p['name']}({p['name']})")

    args = ", ".join([p["name"] for p in outs])
    fmt = " ".join(["%0d"] * len(outs))
    rst_release = (
        f"    {rst['name']} = 0;" if rst else "    ;"
    )

    return f"""`timescale 1ns/1ps
module auto_tb;
{chr(10).join(decls)}
  integer i;
  {top} uut ({", ".join(conns)});

  always #5 {clk['name']} = ~{clk['name']};

  initial begin
    $display("HDR {' '.join(p['name'] for p in outs)}");
    @(negedge {clk['name']});
    @(negedge {clk['name']});
    {rst_release}
    for (i = 0; i < {cycles}; i = i + 1) begin
      @(negedge {clk['name']});
      $display("ROW {fmt}", {args});
    end
    $finish;
  end
endmodule
"""


# ------------------------------------------------------------------ run ---


def simulate(source: str):
    """Compile + run the submitted source. Returns a JSON-safe dict."""
    name, ports = parse_ports(source)
    if not ports:
        return {"ok": False, "error": "No module with input/output ports found."}

    clk, rst, data_in, outs = classify(ports)
    if not outs:
        return {"ok": False, "error": "The module has no outputs, so nothing can be shown."}

    mode = "seq" if clk else "comb"
    cycles = 64

    wd = Path(tempfile.mkdtemp(prefix="vsim_"))
    try:
        src_file = wd / "dut.v"
        lines = source.splitlines()
        if not any("`timescale" in ln for ln in lines):
            source = "`timescale 1ns/1ps\n" + source
        src_file.write_text(source, encoding="utf-8", errors="replace")

        if mode == "seq":
            tb = build_seq_tb(name, ports, clk, rst, data_in, outs, cycles)
        else:
            tb = build_comb_tb(name, ports, data_in, outs, cycles)
        (wd / "tb.v").write_text(tb, encoding="utf-8")

        cp = subprocess.run(
            [IVERILOG, "-o", str(wd / "sim.vvp"), "-g2005",
             str(src_file), str(wd / "tb.v")],
            capture_output=True, text=True, timeout=90,
        )
        if cp.returncode != 0:
            raw = (cp.stderr or cp.stdout or "compile failed").strip()
            # hide the throwaway temp directory: show it as the file he pasted
            raw = raw.replace(str(wd) + os.sep, "").replace(str(wd), "")
            raw = raw.replace("\\", "/")
            return {
                "ok": False,
                "stage": "compile",
                "error": raw[:4000],
            }

        rp = subprocess.run(
            [VVP, str(wd / "sim.vvp")],
            capture_output=True, text=True, timeout=90,
        )
        out = rp.stdout

        rows, hdr = [], []
        for line in out.splitlines():
            line = line.strip()
            if line.startswith("HDR "):
                hdr = line[4:].split()
            elif line.startswith("ROW "):
                parts = line[4:].split()
                vals = [int(x) for x in parts if re.fullmatch(r"-?\d+", x)]
                rows.append(vals)

        if not rows:
            return {
                "ok": False,
                "stage": "run",
                "error": (out + rp.stderr).strip()[:4000] or "simulation produced no rows",
            }

        # last output column = the value we light on the LEDs
        led_vals = [r[-1] for r in rows]
        serial = {
            "ok": True,
            "mode": mode,
            "module": name,
            "header": hdr,
            "rows": rows[:256],
            "led": led_vals[:256],
            "ports": ports,
            "log": out.strip()[:4000],
        }
        return serial
    except subprocess.TimeoutExpired:
        return {"ok": False, "stage": "run", "error": "Simulation timed out."}
    finally:
        shutil.rmtree(wd, ignore_errors=True)


# ---------------------------------------------------------------- server ---


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, body, ctype="application/json"):
        data = body.encode("utf-8") if isinstance(body, str) else body
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path in ("/", "/index.html"):
            path = "/lab.html"
        if path in ("/tables.js", "/seq_tables.json"):
            f = HERE / path.lstrip("/")
        else:
            f = HERE / path.lstrip("/")
        if not f.exists() or not f.is_file():
            self._send(404, json.dumps({"error": "not found"}))
            return
        ctype = {
            ".html": "text/html; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".mjs": "text/javascript; charset=utf-8",
            ".json": "application/json",
            ".css": "text/css",
            ".wasm": "application/wasm",
        }.get(f.suffix, "text/plain; charset=utf-8")
        self._send(200, f.read_bytes(), ctype)

    def do_POST(self):
        if self.path.split("?")[0] != "/api/sim":
            self._send(404, json.dumps({"error": "not found"}))
            return
        try:
            n = int(self.headers.get("Content-Length", 0))
            payload = json.loads(self.rfile.read(n) or b"{}")
            code = payload.get("code", "")
            if not isinstance(code, str) or not code.strip():
                self._send(400, json.dumps({"ok": False, "error": "Empty source."}))
                return
            if len(code) > 200_000:
                self._send(413, json.dumps({"ok": False, "error": "Source too large."}))
                return
            result = simulate(code)
            self._send(200, json.dumps(result))
        except Exception as e:                       # noqa: BLE001
            self._send(500, json.dumps({"ok": False, "error": f"{type(e).__name__}: {e}"}))


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    for tool in (IVERILOG, VVP):
        if not os.path.exists(tool):
            print(f"!! missing {tool}\n   install oss-cad-suite or fix TOOLS in this file",
                  file=sys.stderr)
            return 1
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"virtual AXPZ7010 lab -> http://127.0.0.1:{port}")
    print(f"   iverilog: {IVERILOG}")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
