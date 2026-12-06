import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// `import.meta.url` is not a file: URL under the vmThreads pool, so resolve
// against the Vitest root (apps/frontend) instead.
const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");

/**
 * Every page and surface background a status colour can land on, across all
 * four palettes and both schemes. A status token has to satisfy its contrast
 * target against the *worst* of these, not just the default page background:
 * status text routinely sits on striped table rows (`--surface-inset`) and
 * panel headers (`--surface`), which are the darkest light values and the
 * lightest dark ones.
 */
const BACKGROUNDS = {
  light: [
    "#ffffff",
    "#f1f4f8",
    "#e2e7ed", // designed
    "#ffffff",
    "#f8fafc",
    "#f1f5f9", // slate-indigo
    "#ffffff",
    "#f4f5f5",
    "#e9edf2", // obsidian-blue
    "#ffffff",
    "#f6f8fa",
    "#eaeef2", // charcoal-primer
  ],
  dark: [
    "#10141b",
    "#181d24",
    "#21272f", // designed
    "#0b0e14",
    "#131720",
    "#1b202c", // slate-indigo
    "#111217",
    "#181b1f",
    "#22252b", // obsidian-blue
    "#0d1117",
    "#161b22",
    "#21262d", // charcoal-primer
  ],
} as const;

/** Default body foreground per scheme, used to check text on status tints. */
const BODY_FOREGROUND = { light: "#181d24", dark: "#f8fafc" } as const;

const ROLES = ["danger", "warning", "success", "info"] as const;
const SCHEMES = ["light", "dark"] as const;

function relativeLuminance(hex: string): number {
  const value = Number.parseInt(hex.slice(1), 16);
  const channel = (raw: number) => {
    const c = raw / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * channel((value >> 16) & 0xff) +
    0.7152 * channel((value >> 8) & 0xff) +
    0.0722 * channel(value & 0xff)
  );
}

function contrastRatio(a: string, b: string): number {
  const [x, y] = [relativeLuminance(a), relativeLuminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function channels(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

/** Hue in degrees, 0 = red. */
function hueAngle(hex: string): number {
  const [r, g, b] = channels(hex).map((c) => c / 255);
  const [max, min] = [Math.max(r, g, b), Math.min(r, g, b)];
  if (max === min) return 0;
  const d = max - min;
  const hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (hue * 60 + 360) % 360;
}

/** Channel spread relative to the brightest channel: 0 is grey, 1 is a pure hue. */
function colourfulness(hex: string): number {
  const [r, g, b] = channels(hex);
  const max = Math.max(r, g, b);
  return max === 0 ? 0 : (max - Math.min(r, g, b)) / max;
}

/**
 * Pulls the `--status-*` declarations out of one marker-delimited section of
 * styles.css. Parsing the stylesheet rather than a duplicated TS copy of the
 * values is the point: it is the shipped stylesheet that has to be correct,
 * and a second copy would drift.
 */
function statusTokens(scheme: "light" | "dark"): Record<string, string> {
  const section = new RegExp(
    `/\\* status-scale:${scheme} \\*/([\\s\\S]*?)/\\* /status-scale:${scheme} \\*/`,
  ).exec(css);
  if (!section) throw new Error(`no "status-scale:${scheme}" marker block in styles.css`);

  const tokens: Record<string, string> = {};
  for (const [, name, value] of section[1].matchAll(/(--status-[\w-]+)\s*:\s*(#[0-9a-f]{6})\s*;/gi)) {
    tokens[name] = value.toLowerCase();
  }
  return tokens;
}

describe.each(SCHEMES)("status scale (%s)", (scheme) => {
  const tokens = statusTokens(scheme);
  const backgrounds = BACKGROUNDS[scheme];

  it("defines a text, solid and bg token for every role", () => {
    expect(Object.keys(tokens).sort()).toEqual(
      ROLES.flatMap((role) => [`--status-${role}`, `--status-${role}-bg`, `--status-${role}-solid`]).sort(),
    );
  });

  describe.each(ROLES)("%s", (role) => {
    const text = () => tokens[`--status-${role}`];
    const solid = () => tokens[`--status-${role}-solid`];
    const tint = () => tokens[`--status-${role}-bg`];

    // Status labels render at 9-11px bold, which is not WCAG "large text",
    // so the 4.5:1 threshold applies rather than the 3:1 large-text one.
    it("text meets AA (4.5:1) on every palette background", () => {
      for (const background of backgrounds) {
        expect(
          contrastRatio(text(), background),
          `${role} text ${text()} on ${background}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    });

    it("text meets AA (4.5:1) on its own tint", () => {
      expect(contrastRatio(text(), tint()), `${role} text on own tint`).toBeGreaterThanOrEqual(4.5);
    });

    // Dots, bars, SVG strokes and left-border accents are non-text UI
    // components conveying state, so WCAG 1.4.11 asks for 3:1.
    it("solid fill meets 3:1 on every palette background", () => {
      for (const background of backgrounds) {
        expect(
          contrastRatio(solid(), background),
          `${role} solid ${solid()} on ${background}`,
        ).toBeGreaterThanOrEqual(3);
      }
    });

    it("tint keeps body text readable", () => {
      expect(
        contrastRatio(BODY_FOREGROUND[scheme], tint()),
        `body text on ${role} tint`,
      ).toBeGreaterThanOrEqual(4.5);
    });
  });

  /**
   * The whole point of the scale is that red/amber/green are told apart at a
   * glance, and that is what the previous tokens failed at — not contrast,
   * which they overshot. Luminance is the wrong axis to assert on: light-mode
   * text tokens all have to be dark to reach AA on white, so they are
   * necessarily close in luminance and it is hue that separates them.
   */
  it("separates every role pair by hue", () => {
    const hues = ROLES.map((role) => ({ role, hue: hueAngle(tokens[`--status-${role}`]) }));
    for (const [i, a] of hues.entries()) {
      for (const b of hues.slice(i + 1)) {
        const delta = Math.abs(a.hue - b.hue);
        expect(
          Math.min(delta, 360 - delta),
          `${a.role} (${a.hue.toFixed(0)}deg) vs ${b.role} (${b.hue.toFixed(0)}deg)`,
        ).toBeGreaterThanOrEqual(25);
      }
    }
  });

  /**
   * Guards the specific regression this scale replaced: dark-mode status text
   * used to be pale pastels (#fcc0bb, #ffdbaf, #b9e9c4) whose channel spread
   * is only 0.21-0.31, i.e. barely tinted white. Every role has to stay
   * colourful enough to read as a colour at 9-11px.
   */
  it("keeps every role colourful rather than a tint of white", () => {
    for (const role of ROLES) {
      expect(colourfulness(tokens[`--status-${role}`]), `${role} text`).toBeGreaterThanOrEqual(0.45);
    }
  });
});

describe("legacy aliases", () => {
  // ~109 call sites still consume --good/--warn/--bad; they must resolve to
  // the scale above rather than to the vendor's text-on-tint tokens.
  it.each([
    ["--bad", "--status-danger"],
    ["--warn", "--status-warning"],
    ["--good", "--status-success"],
    ["--bad-bg", "--status-danger-bg"],
    ["--warn-bg", "--status-warning-bg"],
    ["--good-bg", "--status-success-bg"],
    ["--info-bg", "--status-info-bg"],
    ["--danger-text", "--status-danger"],
    ["--danger-bg", "--status-danger-bg"],
    ["--danger-border", "--status-danger-solid"],
  ])("%s resolves to %s", (alias, target) => {
    expect(css).toMatch(new RegExp(`${alias}\\s*:\\s*var\\(${target}\\)\\s*;`));
  });

  it("no longer routes status colour through the vendor text-on-tint tokens", () => {
    expect(css).not.toMatch(/--(good|warn|bad|danger-text):\s*var\(--ds-color-status-/);
  });
});
