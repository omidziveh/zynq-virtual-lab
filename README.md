# Zynq Virtual Lab — an AXPZ7010 board in your browser

A Verilog lab bench that runs **entirely in the browser**. Paste a module, get a
truth table, and — for clocked designs — a board with real keys, LEDs and a step
control. No Vivado, no cable, no board, no server.

Built for the Sharif University *Logic Circuits & Digital Systems* lab, whose
target board is the **AXPZ7010 (Zynq‑7010, `xc7z010clg400-1`)**, but nothing here
is specific to one course.

**Live:** https://zynq-virtual-lab.omidziveh1386.workers.dev

## Why

Programming the real board costs minutes per iteration, and the board is not
always within reach. The two things you actually need while writing lab code —
*does my truth table match the sheet* and *does my state machine move the way I
think* — are answerable in about a second.

## What it does

| Piece | Detail |
| --- | --- |
| Engine | Icarus Verilog 14.0 compiled to WebAssembly — preprocessor, compiler and runtime all in the page |
| Combinational | Module with no clock → exhaustive input sweep → truth table |
| Sequential | Module with a clock → 120 cycles, keys sampled per cycle, Step / Run / Back / Reset |
| Board | Keys are **active LOW**, LEDs **active HIGH**, matching the AXPZ7010 pin table |
| Editor | CodeMirror 5 with Verilog highlighting, auto-indent, bracket matching, completion |
| Divider handling | Integer `parameter`s that look like 50 MHz dividers are shrunk to 12 while viewing, so state changes are visible instead of frozen |

## Run it

### Locally, with just a browser
```bash
cd lab
python server.py        # or double-click start.bat on Windows
```
Open http://127.0.0.1:8765

The page works from `file://` only if your browser allows ES modules from local
files; the small server avoids that entirely (it just serves static files —
compilation happens in the browser either way).

### On a phone or another machine
Deploy the folder as a static site (Cloudflare Workers, GitHub Pages, Netlify…).
Nothing has to be installed on the device.

## The Lab 6 designs

`lab6/lab6.v` contains the three Experiment 6 designs written to the sheet:

- **Q4 `LED_flow`** — one lit LED travels the strip; `button1` halves the period,
  `button2` doubles it.
- **Q5 `freq_converter`** — 50 MHz in → 4 / 6 / 8 / 10 Hz out selected by `mode`.
- **Q6 `miniGame`** — LED walks toward the middle; press when the middle LED is
  lit to advance slow → medium → fast. Three levels, then every LED lights.

Every divider is a **parameter**, so the same source runs on hardware with the
50 MHz defaults and in simulation with tiny values.

```bash
cd lab6
iverilog -o tb.vvp -g2005 lab6.v lab6_tb.v && vvp tb.vvp
```

## How the two modes work

**Combinational.** The page parses the port list, drives every input combination
through the module, and prints one row per combination. A bus named `button` is
driven inverted, so rows read in *pressed-key* order (`0000` = nothing pressed),
which is how the lab sheets tabulate things.

**Sequential.** Keys are held states, not events: the page packs the key state
for each cycle into one vector and the generated testbench applies it before
every clock edge. Toggling a key re-simulates the run with the new state; it
never interrupts stepping.

## Repository layout

```
lab/            the simulator page + engine
  wasm/         Icarus Verilog compiled to WebAssembly (GPL-2.0, see below)
  cm/           CodeMirror 5 and add-ons (MIT)
  server.py     static file server, standard library only
lab6/           Experiment 6 designs + behavioural testbench
seq/            clocked demo board (counter, LED flow, traffic FSM)
```

## Licensing

This repository bundles third-party software:

- **Icarus Verilog** (`lab/wasm/`) — the WebAssembly build comes from
  [VeriSim](https://github.com/senolgulgonul/verisim). Icarus Verilog is
  **GPL‑2.0**; the licence text is at `lab/wasm/LICENSE-iverilog-gpl2.txt`.
- **CodeMirror 5** (`lab/cm/`) — MIT.

Because the bundled Icarus Verilog binaries are GPL‑2.0, redistributing this
repository (or a built site containing them) carries the GPL‑2.0 obligations for
those components. The original code in this repo is offered under the same terms
for simplicity.

## Not included

This simulates the **PL fabric** — your gates. It is not a Zynq SoC model: no
Cortex‑A9, no DDR, no Linux. Anything where the processing system talks to the
fabric needs a full SoC simulator, which is a different project.
