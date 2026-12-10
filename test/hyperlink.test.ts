// deno-lint-ignore-file no-control-regex
import { beforeEach, describe, expect, it } from "./suite.ts";
import { createTerm, type RenderOptions, type Term } from "../term.ts";
import { close, fixed, grow, type Op, open, rgba, text } from "../ops.ts";
import type { CapabilityEvent } from "../input.ts";

const DOCS = "https://example.com";
const GUIDE = "https://example.com/guide";

// OSC 8 with no parameters, terminated by ST
const link = (target: string) => `\x1b]8;;${target}\x1b\\`;
const CLOSE = link("");

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

const errorTypes = (errors: { type: string }[]) => errors.map((e) => e.type);

/** The OSC 8 targets in output order; "" is a close. */
function targets(bytes: Uint8Array): string[] {
  return [...decode(bytes).matchAll(/\x1b\]8;;([^\x1b]*)\x1b\\/g)].map((m) =>
    m[1]
  );
}

/** The glyphs a render wrote, without the sequences around them. */
function glyphs(bytes: Uint8Array): string {
  return decode(bytes)
    .replace(/\x1b\][^\x1b\x07]*(\x1b\\|\x07)/g, "")
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
}

const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿＀-｠]/;

/**
 * A terminal screen. Writing render output to it places each glyph in its
 * cell together with the link that was open when the glyph arrived, the way
 * a terminal attaches OSC 8 links. Output from later renders lands on the
 * same cells, so the screen shows what a user would see and could click.
 */
function createScreen(w: number, h: number) {
  let cells = Array.from(
    { length: h },
    () => Array.from({ length: w }, () => ({ glyph: " ", target: "" })),
  );
  let open = "";

  function put(x: number, y: number, glyph: string) {
    if (x >= 0 && x < w && y >= 0 && y < h) {
      cells[y][x] = { glyph, target: open };
    }
  }

  return {
    /** The target left open by everything written so far; "" when none. */
    get open() {
      return open;
    },

    write(bytes: Uint8Array): void {
      let ansi = decode(bytes);
      let x = 0;
      let y = 0;
      for (let i = 0; i < ansi.length;) {
        if (ansi.startsWith("\x1b[", i)) {
          let end = i + 2;
          while (/[0-9;?]/.test(ansi[end])) end++;
          if (ansi[end] === "H") {
            let [row, col] = ansi.slice(i + 2, end).split(";");
            y = (parseInt(row) || 1) - 1;
            x = (parseInt(col) || 1) - 1;
          }
          i = end + 1;
        } else if (ansi.startsWith("\x1b]", i)) {
          let end = ansi.indexOf("\x1b\\", i);
          if (end < 0) throw new Error("Unterminated OSC sequence");
          let body = ansi.slice(i + 2, end);
          if (body.startsWith("8;")) {
            open = body.slice(body.indexOf(";", 2) + 1);
          }
          i = end + 2;
        } else if (ansi[i] === "\n") {
          y++;
          x = 0;
          i++;
        } else {
          let glyph = String.fromCodePoint(ansi.codePointAt(i)!);
          i += glyph.length;
          put(x++, y, glyph);
          if (WIDE.test(glyph)) put(x++, y, "");
        }
      }
    },

    /** The glyph grid, with trailing spaces trimmed. */
    text(): string {
      return cells
        .map((row) => row.map((c) => c.glyph).join("").trimEnd())
        .join("\n");
    },

    /**
     * The link grid: each linked cell shows the letter `legend` gives its
     * target, and each unlinked cell shows ".".
     */
    links(legend: Record<string, string>): string {
      return cells
        .map((row) =>
          row.map((c) => c.target ? legend[c.target] : ".").join("")
        )
        .join("\n");
    },
  };
}

const LEGEND = { [DOCS]: "d", [GUIDE]: "g" };

/** A root that stacks its children as rows. */
function rows(...children: Op[]): Op[] {
  return [
    open("root", {
      layout: { width: grow(), height: grow(), direction: "ttb" },
    }),
    ...children,
    close(),
  ];
}

/** One row of texts laid out left to right. */
function line(id: string, ...children: Op[]): Op[] {
  return [
    open(id, { layout: { height: fixed(1), direction: "ltr" } }),
    ...children,
    close(),
  ];
}

/** "see docs now" on one row, with `props` on the word "docs". */
function sentence(props: { href?: string } = {}): Op[] {
  return rows(
    ...line("line", text("see "), text("docs", props), text(" now")),
  );
}

/** A two-cell plain panel floating over columns 5 and 6 of the first row. */
function cover(): Op[] {
  return [
    open("cover", {
      layout: { width: fixed(2), height: fixed(1) },
      floating: { x: 5, y: 0, attachTo: "root" },
    }),
    text("XX"),
    close(),
  ];
}

describe("hyperlinks", () => {
  let term: Term;
  let screen: ReturnType<typeof createScreen>;

  /** Render on the shared term and show the output on the shared screen. */
  function show(ops: Op[], options?: RenderOptions) {
    let result = term.render(ops, options);
    screen.write(result.output);
    return result;
  }

  beforeEach(async () => {
    term = await createTerm({ width: 12, height: 2 });
    screen = createScreen(12, 2);
  });

  describe("framing", () => {
    it("opens the link before the text and closes it after", () => {
      let output = decode(term.render(sentence({ href: DOCS })).output);

      expect(output).toContain(`see ${link(DOCS)}docs${CLOSE} now`);
    });

    it("adds nothing but the open and the close to the unlinked output", async () => {
      let plain = await createTerm({ width: 12, height: 2 });
      let expected = plain.render(sentence());
      let result = term.render(sentence({ href: DOCS }));

      expect(decode(result.output).replace(link(DOCS), "").replace(CLOSE, ""))
        .toBe(decode(expected.output));
      expect(result.info.get("line")!.bounds).toEqual(
        expected.info.get("line")!.bounds,
      );
    });

    it("emits no OSC 8 for a frame without links", async () => {
      let plain = await createTerm({ width: 12, height: 2 });
      let expected = decode(plain.render(sentence()).output);

      let result = term.render(sentence({ href: "" }));

      expect(expected).not.toContain("\x1b]8");
      expect(decode(result.output)).toBe(expected);
      expect(result.errors).toEqual([]);
    });
  });

  describe("linked cells", () => {
    it("links the glyph cells and nothing around them", () => {
      show(rows(
        open("box", {
          layout: { width: fixed(8), height: fixed(1) },
          bg: rgba(0, 0, 255),
        }),
        text("docs", { href: DOCS }),
        close(),
      ));

      expect(screen.text()).toBe("docs\n");
      expect(screen.links(LEGEND)).toBe([
        "dddd........",
        "............",
      ].join("\n"));
    });

    it("links every wrapped line to the same target", () => {
      show(rows(
        open("box", { layout: { width: fixed(5), height: fixed(2) } }),
        text("read docs", { href: DOCS }),
        close(),
      ));

      // the space at the wrap boundary is dropped, so it has no cell
      expect(screen.text()).toBe("read\ndocs");
      expect(screen.links(LEGEND)).toBe([
        "dddd........",
        "dddd........",
      ].join("\n"));
    });

    it("links both cells of a wide glyph", () => {
      show(rows(text("日本", { href: DOCS })));

      expect(screen.text()).toBe("日本\n");
      expect(screen.links(LEGEND)).toBe([
        "dddd........",
        "............",
      ].join("\n"));
    });

    it("gives adjacent texts their own targets", () => {
      show(rows(
        ...line(
          "line",
          text("docs", { href: DOCS }),
          text("guide", { href: GUIDE }),
          text("end"),
        ),
      ));

      expect(screen.text()).toBe("docsguideend\n");
      expect(screen.links(LEGEND)).toBe([
        "ddddggggg...",
        "............",
      ].join("\n"));
    });

    it("does not link clipped cells", () => {
      show(rows(
        open("box", {
          layout: { width: fixed(3), height: fixed(1) },
          clip: { horizontal: true },
        }),
        text("docs", { href: DOCS, wrap: 2 }),
        close(),
      ));

      expect(screen.text()).toBe("doc\n");
      expect(screen.links(LEGEND)).toBe([
        "ddd.........",
        "............",
      ].join("\n"));
    });

    it("unlinks cells that plain text is drawn over", () => {
      show(rows(...sentence({ href: DOCS }).slice(1, -1), ...cover()));

      expect(screen.text()).toBe("see dXXs now\n");
      expect(screen.links(LEGEND)).toBe([
        "....d..d....",
        "............",
      ].join("\n"));
    });

    it("unlinks cells that a background and border are drawn over", () => {
      show(rows(
        text("documentation", { href: DOCS, wrap: 2 }),
        open("panel", {
          layout: { width: fixed(4), height: fixed(2) },
          floating: { x: 2, y: 0, attachTo: "root" },
          bg: rgba(0, 0, 255),
          border: { left: 1 },
        }),
        close(),
      ));

      expect(screen.text()).toBe("do│   ntatio\n  │");
      expect(screen.links(LEGEND)).toBe([
        "dd....dddddd",
        "............",
      ].join("\n"));
    });

    it("lets a link drawn over another link replace it", () => {
      show(rows(
        text("documentation", { href: DOCS, wrap: 2 }),
        open("cover", {
          layout: { width: fixed(5), height: fixed(1) },
          floating: { x: 2, y: 0, attachTo: "root" },
        }),
        text("guide", { href: GUIDE }),
        close(),
      ));

      expect(screen.text()).toBe("doguidetatio\n");
      expect(screen.links(LEGEND)).toBe([
        "ddgggggddddd",
        "............",
      ].join("\n"));
    });
  });

  describe("diffing", () => {
    it("re-emits exactly the linked cells when only href changes", () => {
      show(sentence({ href: DOCS }));

      let result = show(sentence({ href: GUIDE }));

      expect(glyphs(result.output)).toBe("docs");
      expect(targets(result.output)).toEqual([GUIDE, ""]);
      expect(screen.text()).toBe("see docs now\n");
      expect(screen.links(LEGEND)).toBe([
        "....gggg....",
        "............",
      ].join("\n"));
    });

    it("emits nothing when the frame repeats", () => {
      show(sentence({ href: DOCS }));

      expect(show(sentence({ href: DOCS })).output.length).toBe(0);
    });

    it("compares targets by value across directives", () => {
      show(sentence({ href: DOCS }));

      let result = show(rows(
        ...line(
          "line",
          text("see "),
          text("do", { href: DOCS.slice(0, 8) + DOCS.slice(8) }),
          text("cs", { href: DOCS }),
          text(" now"),
        ),
      ));

      expect(result.output.length).toBe(0);
    });

    it("unlinks the cells when href is removed", () => {
      show(sentence({ href: DOCS }));

      let result = show(sentence());

      expect(glyphs(result.output)).toBe("docs");
      expect(targets(result.output)).toEqual([]);
      expect(screen.text()).toBe("see docs now\n");
      expect(screen.links(LEGEND)).toBe([
        "............",
        "............",
      ].join("\n"));
    });

    it("links the cells when href is added", () => {
      show(sentence());

      let result = show(sentence({ href: DOCS }));

      expect(glyphs(result.output)).toBe("docs");
      expect(targets(result.output)).toEqual([DOCS, ""]);
      expect(screen.links(LEGEND)).toBe([
        "....dddd....",
        "............",
      ].join("\n"));
    });

    it("unlinks cells a later frame covers and relinks them when uncovered", () => {
      let linked = sentence({ href: DOCS });
      show(linked);

      show(rows(...linked.slice(1, -1), ...cover()));
      expect(screen.text()).toBe("see dXXs now\n");
      expect(screen.links(LEGEND)).toBe([
        "....d..d....",
        "............",
      ].join("\n"));

      let result = show(linked);
      expect(glyphs(result.output)).toBe("oc");
      expect(screen.text()).toBe("see docs now\n");
      expect(screen.links(LEGEND)).toBe([
        "....dddd....",
        "............",
      ].join("\n"));
    });

    it("moves the link with the text", () => {
      show(rows(text("docs", { href: DOCS })));

      show(rows(...line("line", text("  "), text("docs", { href: DOCS }))));

      expect(screen.text()).toBe("  docs\n");
      expect(screen.links(LEGEND)).toBe([
        "..dddd......",
        "............",
      ].join("\n"));
    });
  });

  describe("replay", () => {
    function nav(): Op[] {
      return [
        open("nav", { layout: { height: fixed(1) } }),
        text("docs", { href: DOCS }),
        close(),
      ];
    }

    it("links a replayed element at its new position", () => {
      let previous = show(rows(...nav()));

      show(rows(text("intro"), previous.info.get("nav")!.replay));

      expect(screen.text()).toBe("intro\ndocs");
      expect(screen.links(LEGEND)).toBe([
        "............",
        "dddd........",
      ].join("\n"));
    });

    it("emits nothing when a replayed link stays in place", () => {
      let previous = show(rows(...nav()));

      let result = show(rows(previous.info.get("nav")!.replay));

      expect(result.output.length).toBe(0);
      expect(screen.links(LEGEND)).toBe([
        "dddd........",
        "............",
      ].join("\n"));
    });

    it("matches the output of the directives it replays", async () => {
      let direct = await createTerm({ width: 12, height: 2 });
      direct.render(rows(...nav()));
      let expected = direct.render(rows(text("intro"), ...nav()));

      let previous = term.render(rows(...nav()));
      let result = term.render(
        rows(text("intro"), previous.info.get("nav")!.replay),
      );

      expect(decode(result.output)).toBe(decode(expected.output));
    });
  });

  describe("line mode", () => {
    function wrapped(): Op[] {
      return rows(
        open("box", { layout: { width: fixed(5), height: fixed(2) } }),
        text("read docs", { href: DOCS }),
        close(),
      );
    }

    it("links the same cells as cursor update mode", () => {
      show(wrapped(), { mode: "line" });

      expect(screen.text()).toBe("read\ndocs");
      expect(screen.links(LEGEND)).toBe([
        "dddd........",
        "dddd........",
      ].join("\n"));
    });

    it("closes the link before each newline so every row stands alone", async () => {
      // the link reaches the last cell of both rows of a 4x2 grid
      let narrow = await createTerm({ width: 4, height: 2 });
      let output = decode(
        narrow.render(rows(text("read docs", { href: DOCS })), {
          mode: "line",
        }).output,
      );

      let lines = output.split("\n").map((row) => {
        let alone = createScreen(4, 1);
        alone.write(new TextEncoder().encode(row));
        return {
          text: alone.text(),
          open: alone.open,
          links: alone.links(LEGEND),
        };
      });

      expect(lines).toEqual([
        { text: "read", open: "", links: "dddd" },
        { text: "docs", open: "", links: "dddd" },
      ]);
    });

    it("re-emits links on every line mode render", () => {
      term.render(wrapped(), { mode: "line" });

      let result = term.render(wrapped(), { mode: "line" });

      expect(targets(result.output)).toEqual([DOCS, "", DOCS, ""]);
    });
  });

  describe("invalid targets", () => {
    let plain: string;

    beforeEach(async () => {
      let unlinked = await createTerm({ width: 12, height: 2 });
      plain = decode(unlinked.render(sentence()).output);
    });

    for (
      let [name, bad] of [
        ["NUL", "\x00"],
        ["BEL", "\x07"],
        ["a newline", "\n"],
        ["ESC", "\x1b"],
        ["DEL", "\x7f"],
        ["the C1 string terminator", "\x9c"],
        ["a non-ASCII letter", "é"],
        ["a wide character", "日"],
        ["a lone surrogate", "\ud800"],
      ]
    ) {
      it(`renders text unlinked when href contains ${name}`, () => {
        let result = term.render(sentence({ href: `${DOCS}/${bad}x` }));

        expect(decode(result.output)).toBe(plain);
        expect(errorTypes(result.errors)).toEqual(["INVALID_HREF"]);
      });
    }

    it("keeps a target from ending the link and starting another sequence", () => {
      let result = term.render(
        sentence({ href: `${DOCS}\x1b\\\x1b]2;owned\x07` }),
      );

      expect(decode(result.output)).toBe(plain);
      expect(errorTypes(result.errors)).toEqual(["INVALID_HREF"]);
    });

    it("accepts every printable ASCII character unchanged", () => {
      let printable = "";
      for (let code = 0x20; code <= 0x7e; code++) {
        printable += String.fromCharCode(code);
      }

      let result = term.render(sentence({ href: printable }));

      expect(targets(result.output)).toEqual([printable, ""]);
      expect(result.errors).toEqual([]);
    });

    it("reports once per frame and still links the valid targets", () => {
      let result = show(rows(
        ...line(
          "line",
          text("one", { href: "\x1b" }),
          text("two", { href: "é" }),
          text("docs", { href: DOCS }),
        ),
      ));

      expect(errorTypes(result.errors)).toEqual(["INVALID_HREF"]);
      expect(screen.text()).toBe("onetwodocs\n");
      expect(screen.links(LEGEND)).toBe([
        "......dddd..",
        "............",
      ].join("\n"));
    });

    it("reports on every frame that carries the invalid target", () => {
      term.render(sentence({ href: "\x1b" }));

      let result = term.render(sentence({ href: "\x1b" }));

      expect(result.output.length).toBe(0);
      expect(errorTypes(result.errors)).toEqual(["INVALID_HREF"]);
    });

    it("unlinks the cells when a valid target becomes invalid", () => {
      show(sentence({ href: DOCS }));

      let result = show(sentence({ href: `${DOCS}\x07` }));

      expect(targets(result.output)).toEqual([]);
      expect(screen.links(LEGEND)).toBe([
        "............",
        "............",
      ].join("\n"));
    });
  });

  describe("render boundaries", () => {
    it("closes a link that reaches the last cell of the frame", async () => {
      let small = await createTerm({ width: 4, height: 1 });
      let tiny = createScreen(4, 1);

      let output = small.render(rows(text("docs", { href: DOCS }))).output;
      tiny.write(output);

      expect(targets(output)).toEqual([DOCS, ""]);
      expect(tiny.links(LEGEND)).toBe("dddd");
      expect(tiny.open).toBe("");
    });

    it("closes before the caret, synchronized update end, pointer shape, and title", async () => {
      let small = await createTerm({ width: 4, height: 1 });
      let events: CapabilityEvent[] = [
        { type: "capability", key: "sync-output", value: true },
        { type: "capability", key: "pointer-shape", value: true },
      ];
      small.update(events);

      let output = decode(
        small.render(
          [
            open("root", {
              layout: { width: grow(), height: grow() },
              cursor: "pointer",
            }),
            text("docs", { href: DOCS, caret: 0 }),
            close(),
          ],
          { pointer: { x: 0, y: 0, down: false }, title: "app" },
        ).output,
      );

      let end = output.lastIndexOf(CLOSE) + CLOSE.length;
      expect(output.slice(0, end)).toMatch(/docs\x1b\]8;;\x1b\\$/);
      expect(output.slice(end)).toBe(
        "\x1b[1;1H\x1b[?25h" + // CUP to the caret, then show the cursor
          "\x1b[?2026l" + // ESU
          "\x1b]22;pointer\x1b\\" + // OSC 22 pointer shape
          "\x1b[22;2t\x1b]2;app\x1b\\", // title push, then OSC 2
      );
    });

    it("starts the next render unlinked", () => {
      show(rows(
        ...line("line", text("docs", { href: DOCS })),
        text("one"),
      ));
      expect(screen.open).toBe("");

      let result = show(rows(
        ...line("line", text("docs", { href: DOCS })),
        text("two"),
      ));

      expect(targets(result.output)).toEqual([]);
      expect(screen.text()).toBe("docs\ntwo");
      expect(screen.links(LEGEND)).toBe([
        "dddd........",
        "............",
      ].join("\n"));
    });
  });

  describe("updates", () => {
    it("redraws links after a resize", () => {
      show(sentence({ href: DOCS }));

      term.update([{ type: "resize", width: 14, height: 1 }]);
      let resized = createScreen(14, 1);
      resized.write(term.render(sentence({ href: DOCS })).output);

      expect(resized.text()).toBe("see docs now");
      expect(resized.links(LEGEND)).toBe("....dddd......");
    });

    it("emits nothing for links when a capability changes", () => {
      show(sentence({ href: DOCS }));

      term.update([{ type: "capability", key: "pointer-shape", value: true }]);

      expect(show(sentence({ href: DOCS })).output.length).toBe(0);
    });
  });

  // Targets have no length cap, and one frame can emit a target many times,
  // so these frames need far more output than a small grid's cells do.
  describe("long targets", () => {
    let longUrl = "https://example.com/".padEnd(3000, "a");
    let hugeUrl = "https://example.com/".padEnd(200_000, "a");
    let legend = { [longUrl]: "L", [hugeUrl]: "H" };

    it("renders a 200 kB target on a one-cell grid", async () => {
      let cell = await createTerm({ width: 1, height: 1 });
      let tiny = createScreen(1, 1);

      let result = cell.render(rows(text("x", { href: hugeUrl })));
      tiny.write(result.output);

      expect(targets(result.output)).toEqual([hugeUrl, ""]);
      expect(tiny.text()).toBe("x");
      expect(tiny.links(legend)).toBe("H");
      expect(tiny.open).toBe("");
      expect(result.errors).toEqual([]);
      expect(result.info.get("root")!.bounds).toEqual({
        x: 0,
        y: 0,
        width: 1,
        height: 1,
      });
    });

    it("renders a long target together with a full title", async () => {
      let cell = await createTerm({ width: 1, height: 1 });
      let title = "t".repeat(4096);

      let result = cell.render(rows(text("x", { href: longUrl })), { title });

      expect(targets(result.output)).toEqual([longUrl, ""]);
      expect(decode(result.output).endsWith(`\x1b]2;${title}\x1b\\`)).toBe(
        true,
      );
      expect(result.errors).toEqual([]);
    });

    for (let mode of [undefined, "line"] as const) {
      it(`renders every repeat of a wrapped target in ${mode ?? "cursor update"} mode`, async () => {
        // eight rows each reopen the target: 24 kB of targets in line mode on a 2x8 grid
        let narrow = await createTerm({ width: 2, height: 8 });
        let tall = createScreen(2, 8);
        let words = ["aa", "bb", "cc", "dd", "ee", "ff", "gg", "hh"];

        let result = narrow.render(
          rows(
            open("box", { layout: { width: fixed(2), height: fixed(8) } }),
            text(words.join(" "), { href: longUrl }),
            close(),
          ),
          { mode },
        );
        tall.write(result.output);

        expect(tall.open).toBe("");
        expect(tall.text()).toBe(words.join("\n"));
        expect(tall.links(legend)).toBe(words.map(() => "LL").join("\n"));
        expect(result.errors).toEqual([]);
      });
    }

    it("renders every repeat of a target in a replayed element", async () => {
      // five linked rows; replaying them one row lower re-emits all of them
      let small = await createTerm({ width: 6, height: 6 });
      let grid = createScreen(6, 6);
      let labels = ["one", "two", "tri", "for", "fiv"];
      let previous = small.render(rows(
        open("nav", { layout: { direction: "ttb" } }),
        ...labels.map((label) => text(label, { href: longUrl })),
        close(),
      ));
      grid.write(previous.output);
      expect(grid.open).toBe("");

      let result = small.render(
        rows(text("intro"), previous.info.get("nav")!.replay),
        { mode: "line" },
      );
      grid.write(result.output);

      expect(grid.open).toBe("");
      expect(grid.text()).toBe(["intro", ...labels].join("\n"));
      expect(grid.links(legend)).toBe(
        ["......", ...labels.map(() => "LLL...")].join("\n"),
      );
      expect(result.errors).toEqual([]);
    });

    it("keeps diffing and rendering after a long frame", async () => {
      let cell = await createTerm({ width: 1, height: 1 });
      let tiny = createScreen(1, 1);
      tiny.write(cell.render(rows(text("x", { href: hugeUrl }))).output);

      expect(cell.render(rows(text("x", { href: hugeUrl }))).output.length)
        .toBe(
          0,
        );

      let result = cell.render(rows(text("y")), { title: "app" });
      tiny.write(result.output);
      expect(targets(result.output)).toEqual([]);
      expect(decode(result.output).endsWith("\x1b]2;app\x1b\\")).toBe(true);
      expect(tiny.text()).toBe("y");
      expect(tiny.links(legend)).toBe(".");

      tiny.write(cell.render(rows(text("y", { href: longUrl }))).output);
      expect(tiny.links(legend)).toBe("L");
    });
  });
});
