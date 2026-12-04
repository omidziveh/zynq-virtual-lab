`timescale 1ns/1ps
// Behavioural testbench for the Lab 6 designs.
// On the board the dividers count 50 MHz; that is far too slow to watch in a
// short simulation, so the same modules are instantiated with small parameter
// values. The logic is untouched — only the period shrinks.
module lab6_tb;

    reg clk = 0;
    always #5 clk = ~clk;

    // ---------------------------------------------------------------- LED_flow
    reg  b1 = 1, b2 = 1;                 // keys idle HIGH
    wire [4:0] flow_led;
    LED_flow #(.HALF(20)) u_flow (
        .clk(clk), .button1(b1), .button2(b2), .LED(flow_led));

    // --------------------------------------------------------- freq_converter
    reg  [1:0] mode = 0;
    wire out_clk;
    freq_converter #(
        .HALF_4HZ(20), .HALF_6HZ(15), .HALF_8HZ(10), .HALF_10HZ(5)
    ) u_freq (.in_clk(clk), .mode(mode), .out_clk(out_clk));

    // --------------------------------------------------------------- miniGame
    reg  gameReset = 1;
    reg  gameBtn = 1;
    wire [4:0] game_led;
    wire [1:0] game_mode;
    miniGame #(.STEP_SLOW(40), .STEP_MED(20), .STEP_FAST(10)) u_game (
        .clk(clk), .gameReset(gameReset), .button(gameBtn),
        .LED(game_led), .mode(game_mode));

    integer i, m, edges;
    integer flow_changes, game_steps;
    reg [4:0] prev;
    reg       out_prev = 0;
    reg [4:0] gprev = 0;

    initial begin
        $display("=== LAB 6 BEHAVIOURAL CHECK (scaled dividers) ===");

        // ---------------- Q4 : count LED position changes -------------------
        prev = flow_led; flow_changes = 0;
        for (i = 0; i < 800; i = i + 1) begin
            @(posedge clk);
            if (flow_led !== prev) begin flow_changes = flow_changes + 1; prev = flow_led; end
        end
        $display("Q4 nominal       : %0d changes / 800 clk   LED=%b", flow_changes, flow_led);

        b1 = 0; @(posedge clk); @(posedge clk); b1 = 1;      // speed up
        flow_changes = 0;
        for (i = 0; i < 800; i = i + 1) begin
            @(posedge clk);
            if (flow_led !== prev) begin flow_changes = flow_changes + 1; prev = flow_led; end
        end
        $display("Q4 after button1 : %0d changes / 800 clk  (expect MORE)", flow_changes);

        b2 = 0; @(posedge clk); @(posedge clk); b2 = 1;      // slow down
        flow_changes = 0;
        for (i = 0; i < 800; i = i + 1) begin
            @(posedge clk);
            if (flow_led !== prev) begin flow_changes = flow_changes + 1; prev = flow_led; end
        end
        $display("Q4 after button2 : %0d changes / 800 clk  (expect FEWER)", flow_changes);

        // ---------------- Q5 : output edges per mode ------------------------
        for (m = 0; m < 4; m = m + 1) begin
            mode = m[1:0];
            @(posedge clk); @(posedge clk);
            edges = 0; out_prev = out_clk;
            for (i = 0; i < 400; i = i + 1) begin
                @(posedge clk);
                if (out_clk !== out_prev) begin edges = edges + 1; out_prev = out_clk; end
            end
            $display("Q5 mode=%0d        : %0d out_clk edges / 400 clk", m, edges);
        end
        mode = 0;

        // ---------------- Q6 : walking + level up ---------------------------
        gameReset = 1; @(posedge clk); @(posedge clk); gameReset = 0;
        gprev = game_led; game_steps = 0;
        for (i = 0; i < 600; i = i + 1) begin
            @(posedge clk);
            if (game_led !== gprev) begin game_steps = game_steps + 1; gprev = game_led; end
        end
        $display("Q6 walking       : %0d LED moves / 600 clk  LED=%b level=%0d",
                 game_steps, game_led, game_mode);

        // press exactly while the middle LED is lit -> should level up
        @(posedge clk);
        wait (game_led === 5'b00100);
        gameBtn = 0; @(posedge clk); @(posedge clk); gameBtn = 1;
        @(posedge clk); @(posedge clk);
        $display("Q6 after good hit: level=%0d (expect 1)  LED=%b", game_mode, game_led);

        $display("=== END ===");
        $finish;
    end
endmodule
