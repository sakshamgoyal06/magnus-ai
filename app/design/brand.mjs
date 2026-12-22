// The app icon, splash, notification dot, favicon and widget previews, from the same paths and colours as the app.
//   npm i --prefix /tmp/brand @resvg/resvg-js && RESVG=/tmp/brand/node_modules/@resvg/resvg-js/index.js \
//     node --experimental-strip-types design/brand.mjs
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { GLYPHS, MARK_QUARTERS } from "../src/lib/icons/glyphs.ts";

const { Resvg } = createRequire(import.meta.url)(process.env.RESVG);
const at = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const dye = { health: "#6FBF73", wealth: "#EDB72F", wisdom: "#8DA2F7", joy: "#F272B6" };
const ink = { bg: "#181416", surface: "#231D20", sunk: "#2C2529", ink: "#F3ECE6", muted: "#ADA1A4", onDye: "#1A1416" };

const png = (file, w, h, body, width = w) => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${body}</svg>`;
  const r = new Resvg(svg, { fitTo: { mode: "width", value: width }, font: { loadSystemFonts: false, fontFiles: ["Medium", "Semi"].map((f) => at(`assets/fonts/LifeOS_${f}.ttf`)) } });
  writeFileSync(at(`assets/${file}`), r.render().asPng());
};
const glyph = (name, x, y, s, fill) => `<path transform="translate(${x} ${y}) scale(${s / 256})" fill-rule="evenodd" fill="${fill}" d="${GLYPHS[name]}"/>`;
const mark = (size, canvas, fill) => {
  const o = (canvas - size) / 2;
  return Object.entries(MARK_QUARTERS).map(([p, d]) => `<path transform="translate(${o} ${o}) scale(${size / 256})" fill="${fill ?? dye[p]}" d="${d}"/>`).join("");
};
const fill = (w, h, c, r = 0) => `<rect width="${w}" height="${h}" rx="${r}" fill="${c}"/>`;

// Android trims an adaptive icon to its middle 66%, so the mark stays inside that circle.
png("icon.png", 1024, 1024, fill(1024, 1024, ink.bg) + mark(600, 1024));
png("android-icon-background.png", 432, 432, fill(432, 432, ink.bg));
png("android-icon-foreground.png", 432, 432, mark(184, 432));
png("android-icon-monochrome.png", 432, 432, mark(184, 432, "#FFFFFF"));
png("notification-icon.png", 96, 96, mark(84, 96, "#FFFFFF"));
png("splash-icon.png", 512, 512, mark(440, 512));
png("favicon.png", 48, 48, mark(44, 48));

// Widget previews: what the picker shows is what lands on the home screen.
const text = (s, x, y, size, c, f = "Medium") => `<text x="${x}" y="${y}" font-family="Anek Devanagari ${f}, Anek Devanagari" font-size="${size}" fill="${c}">${s}</text>`;
const box = (x, y, w, h, c, r = 14) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${c}"/>`;
png("widget-capture.png", 320, 66, fill(320, 66, ink.surface, 22) + box(8, 8, 172, 50, ink.sunk) + text("Tell Magnus…", 22, 38, 14, ink.muted)
  + box(188, 8, 58, 50, ink.ink) + glyph("microphone", 206, 22, 22, ink.bg) + box(254, 8, 58, 50, ink.sunk) + glyph("camera", 272, 22, 22, ink.ink), 960);
png("widget-mic.png", 160, 66, fill(160, 66, ink.surface, 22) + `<circle cx="30" cy="33" r="18" fill="${ink.ink}"/>` + glyph("microphone", 20, 23, 20, ink.bg) + text("Talk to Magnus", 58, 38, 14, ink.ink), 480);
png("widget-today.png", 320, 146, fill(320, 146, ink.surface, 22) + text("One thing", 14, 28, 13, ink.muted) + box(14, 38, 28, 28, dye.health, 9) + glyph("health", 19, 43, 18, ink.onDye)
  + text("Evening run, 4 km", 50, 58, 16, ink.ink) + text("Your focus today", 14, 86, 13, ink.muted)
  + box(14, 98, 80, 34, ink.ink, 12) + glyph("play", 26, 107, 16, ink.bg) + text("Do it", 48, 120, 14, ink.bg)
  + box(102, 98, 74, 34, ink.sunk, 12) + text("Not now", 114, 120, 14, ink.ink) + box(184, 98, 40, 34, ink.sunk, 12) + glyph("microphone", 196, 107, 16, ink.ink), 960);
