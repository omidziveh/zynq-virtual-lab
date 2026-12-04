// ============================================================================
// Experiment 6 — sequential logic on the AXPZ7010 (Zynq-7010, xc7z010clg400-1)
// Q4 : LED_flow   Q5 : freq_converter   Q6 : miniGame
// Keys are active LOW on this board, LEDs active HIGH.
//
// Every divider is a PARAMETER so the same source runs on the board (defaults
// below, sized for the 50 MHz PL clock) and in simulation (override them with
// small numbers to watch the behaviour in a few hundred cycles).
// ============================================================================

// ---------- Q4 : LED flow (Sheet 6-3) ----------
// One lit LED travels along the strip. Position changes at the nominal 2 Hz;
// button1 halves the period, button2 doubles it. After both are pressed the
// speed settles at half the original.
module LED_flow #(
    parameter integer HALF = 12_500_000     // 50 MHz / 2 / 2 Hz
)(
    input  wire       clk,
    input  wire       button1,
    input  wire       button2,
    output reg  [4:0] LED
);
    reg [23:0] div;
    reg [1:0]  speed;       // 0 = nominal, 1 = slower, 2 = faster
    reg [1:0]  b1s, b2s;    // synchronisers
    reg        b1d, b2d;    // previous samples (edge detect)
    reg [2:0]  period;      // ticks per step
    reg [2:0]  step_cnt;

    wire tick     = (div == HALF - 1);
    wire b1_press = b1s & ~b1d;
    wire b2_press = b2s & ~b2d;

    initial begin
        div = 24'd0; speed = 2'd1; period = 3'd2; step_cnt = 3'd0;
        b1s = 1'b0; b2s = 1'b0; b1d = 1'b0; b2d = 1'b0;
        LED = 5'b00001;
    end

    always @(posedge clk) begin
        b1s <= ~button1;        // keys idle HIGH: invert once
        b2s <= ~button2;
        b1d <= b1s;
        b2d <= b2s;

        if (b1_press && speed > 2'd0) speed <= speed - 2'd1;   // button1 = faster
        if (b2_press && speed < 2'd2) speed <= speed + 2'd1;   // button2 = slower

        // period counts ticks per step: 1 = fast, 2 = nominal, 4 = slow
        case (speed)
            2'd0: period <= 3'd1;
            2'd1: period <= 3'd2;
            default: period <= 3'd4;
        endcase

        if (tick) begin
            div <= 24'd0;
            if (step_cnt == 3'd0) begin
                LED      <= {LED[3:0], LED[4]};    // rotate the lit LED
                step_cnt <= (period == 3'd1) ? 3'd0 : period - 3'd1;
            end else begin
                step_cnt <= step_cnt - 3'd1;
            end
        end else begin
            div <= div + 24'd1;
        end
    end
endmodule


// ---------- Q5 : frequency converter (Sheet 6-4) ----------
// 50 MHz input -> 4 / 6 / 8 / 10 Hz square wave selected by `mode`.
module freq_converter #(
    parameter integer HALF_4HZ  = 6_250_000,   // 50 MHz / 2 / 4 Hz
    parameter integer HALF_6HZ  = 4_166_667,
    parameter integer HALF_8HZ  = 3_125_000,
    parameter integer HALF_10HZ = 2_500_000
)(
    input  wire       in_clk,
    input  wire [1:0] mode,
    output reg        out_clk
);
    reg [23:0] limit;
    reg [23:0] cnt;
    reg [1:0]  mode_prev;
    reg        mode_changed;

    initial begin
        cnt = 24'd0; out_clk = 1'b0; mode_prev = 2'd0; mode_changed = 1'b0;
    end

    always @(posedge in_clk) begin
        case (mode)
            2'd0:    limit = HALF_4HZ;
            2'd1:    limit = HALF_6HZ;
            2'd2:    limit = HALF_8HZ;
            default: limit = HALF_10HZ;
        endcase

        mode_prev    <= mode;
        mode_changed <= (mode != mode_prev);

        if (mode_changed) begin
            cnt <= 24'd0;              // restart cleanly when the level changes
        end else if (cnt >= limit - 24'd1) begin
            cnt     <= 24'd0;
            out_clk <= ~out_clk;
        end else begin
            cnt <= cnt + 24'd1;
        end
    end
endmodule


// ---------- Q6 : mini game (Sheet 6-7 / 6-8) ----------
// A single lit LED walks toward the middle and bounces off the ends. Press the
// key when the middle LED (LED2) is lit to reach the next level:
// slow -> medium -> fast. Pressing at the wrong moment drops back to level 1.
// Clearing all three lights every LED.
module miniGame #(
    parameter integer STEP_SLOW = 1_250_000,   // ~10 steps/s at 50 MHz
    parameter integer STEP_MED  =   500_000,   // ~25 steps/s
    parameter integer STEP_FAST =   200_000    // ~50 steps/s
)(
    input  wire       clk,
    input  wire       gameReset,
    input  wire       button,
    output reg  [4:0] LED,
    output reg  [1:0] mode        // level number
);
    localparam [1:0] SLOW = 2'd0, FAST = 2'd2;
    localparam [1:0] S_IDLE = 2'd0, S_PLAY = 2'd1, S_WIN = 2'd2, S_LOSE = 2'd3;

    reg [1:0]  state;
    reg [23:0] div;
    reg [2:0]  pos;          // 0..4, position of the lit LED
    reg        dir;          // 0 = moving right, 1 = moving left
    reg [1:0]  bsync, bd;    // synchroniser + previous sample

    wire press  = bsync & ~bd;
    wire at_end = (dir == 1'b0) ? (pos == 3'd4) : (pos == 3'd0);

    reg [23:0] step_limit;
    always @(*) begin
        case (mode)
            2'd0:    step_limit = STEP_SLOW;
            2'd1:    step_limit = STEP_MED;
            default: step_limit = STEP_FAST;
        endcase
    end

    initial begin
        state = S_IDLE; div = 24'd0; pos = 3'd0; dir = 1'b0;
        bsync = 2'd0; bd = 2'd0; mode = SLOW; LED = 5'b00001;
    end

    always @(posedge clk) begin
        bsync <= ~button;
        bd    <= bsync;
    end

    always @(posedge clk) begin
        if (gameReset) begin
            state <= S_IDLE;
            mode  <= SLOW;
            pos   <= 3'd0;
            dir   <= 1'b0;
            div   <= 24'd0;
            LED   <= 5'b00001;
        end else begin
            case (state)
                S_IDLE: begin
                    pos   <= 3'd0;
                    dir   <= 1'b0;
                    div   <= 24'd0;
                    LED   <= 5'b00001;
                    state <= S_PLAY;
                end

                S_PLAY: begin
                    if (press && (pos == 3'd2)) begin
                        if (mode == FAST) begin
                            state <= S_WIN;          // beat all three levels
                            LED   <= 5'b11111;
                        end else begin
                            mode  <= mode + 2'd1;    // next level, faster
                            pos   <= 3'd0;
                            dir   <= 1'b0;
                            div   <= 24'd0;
                            LED   <= 5'b00001;
                        end
                    end else if (press) begin
                        state <= S_LOSE;             // pressed too early / late
                    end else if (div >= step_limit - 24'd1) begin
                        div <= 24'd0;
                        if (at_end) begin
                            dir <= ~dir;             // bounce at either end
                            LED <= (pos == 3'd4) ? 5'b01000 : 5'b00010;
                        end else begin
                            pos <= dir ? (pos - 3'd1) : (pos + 3'd1);
                            LED <= 5'b00001 << (dir ? (pos - 3'd1) : (pos + 3'd1));
                        end
                    end else begin
                        div <= div + 24'd1;
                    end
                end

                S_LOSE: begin
                    mode  <= SLOW;                   // back to level one
                    pos   <= 3'd0;
                    dir   <= 1'b0;
                    div   <= 24'd0;
                    LED   <= 5'b00001;
                    state <= S_PLAY;
                end

                S_WIN: begin
                    LED <= 5'b11111;
                end
            endcase
        end
    end
endmodule
