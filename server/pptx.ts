import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { DeckConfig, DeckSlide, ProjectAsset, ThemeTokens } from '../shared/types.js';
import { getTheme } from '../shared/themes.js';

/**
 * The renderer uses the same 1280 × 720 design grid as the browser preview.
 * 1 CSS pixel = 1/96 inch, so the exported 16:9 deck matches the editor exactly.
 */
const SLIDE_W = 1280;
const SLIDE_H = 720;
const inPx = (px: number) => px / 96;
const ptPx = (px: number) => px * 0.75;
const hex = (color: string) => color.replace('#', '').toUpperCase();

type Pptx = any;
type Slide = ReturnType<Pptx['addSlide']>;

interface RenderOptions {
  projectTitle: string;
  config: DeckConfig;
  brandFooter?: string;
  logoPath?: string;
  assetPaths: Map<string, string>;
  assets: ProjectAsset[];
}

function shape(slide: Slide, pptx: Pptx, type: keyof Pptx['ShapeType'], options: Record<string, unknown>): void {
  slide.addShape(pptx.ShapeType[type] as never, options as never);
}

function text(slide: Slide, value: string, options: Record<string, unknown>): void {
  if (!value) return;
  slide.addText(value, options as never);
}

function fontFor(theme: ThemeTokens, role: 'title' | 'body' | 'display' = 'body'): string {
  if (role === 'title') return theme.titleFont;
  if (role === 'display') return theme.displayFont;
  return theme.bodyFont;
}

function titleSize(textValue: string, base: number): number {
  const length = [...textValue].reduce((sum, char) => sum + (/[\u2e80-\u9fff]/.test(char) ? 1 : 0.56), 0);
  if (length > 70) return base * 0.55;
  if (length > 58) return base * 0.62;
  if (length > 46) return base * 0.7;
  if (length > 36) return base * 0.8;
  if (length > 26) return base * 0.9;
  return base;
}

function contentTop(slide: DeckSlide): number {
  return slide.subtitle ? 236 : 210;
}

function footer(
  slide: Slide,
  pptx: Pptx,
  theme: ThemeTokens,
  options: RenderOptions,
  page: number,
  total: number,
): void {
  shape(slide, pptx, 'line', {
    x: inPx(88),
    y: inPx(670),
    w: inPx(1104),
    h: 0,
    line: { color: hex(theme.line), width: 0.75 },
  });
  let footerX = 88;
  if (options.logoPath && fs.existsSync(options.logoPath)) {
    slide.addImage({
      path: options.logoPath,
      x: inPx(88),
      y: inPx(679),
      w: inPx(70),
      h: inPx(22),
      sizing: { type: 'contain', w: inPx(70), h: inPx(22) },
      altText: 'Brand logo',
    });
    footerX = 172;
  }
  text(slide, options.brandFooter || options.projectTitle, {
    x: inPx(footerX),
    y: inPx(682),
    w: inPx(700 - (footerX - 88)),
    h: inPx(20),
    fontFace: theme.bodyFont,
    fontSize: ptPx(10),
    color: hex(theme.muted),
    margin: 0,
    charSpacing: 0.5,
  });
  text(slide, `${String(page).padStart(2, '0')} / ${String(total).padStart(2, '0')}`, {
    x: inPx(1120),
    y: inPx(682),
    w: inPx(72),
    h: inPx(20),
    fontFace: fontFor(theme, 'display'),
    fontSize: ptPx(10),
    color: hex(theme.muted),
    align: 'right',
    margin: 0,
    charSpacing: 1,
  });
}

function motif(slide: Slide, pptx: Pptx, theme: ThemeTokens, variant: 'cover' | 'content' | 'section'): void {
  if (theme.motif === 'editorial') {
    shape(slide, pptx, 'line', {
      x: inPx(88),
      y: inPx(42),
      w: inPx(1104),
      h: 0,
      line: { color: hex(theme.text), width: 1.4 },
    });
    shape(slide, pptx, 'rect', {
      x: inPx(88),
      y: inPx(42),
      w: inPx(54),
      h: inPx(5),
      fill: { color: hex(theme.accent) },
      line: { color: hex(theme.accent), width: 0 },
    });
    text(slide, 'AI PPT STUDIO', {
      x: inPx(1000),
      y: inPx(48),
      w: inPx(192),
      h: inPx(16),
      align: 'right',
      fontFace: theme.bodyFont,
      fontSize: ptPx(8),
      color: hex(theme.muted),
      charSpacing: 2,
      margin: 0,
    });
  } else if (theme.motif === 'grid') {
    for (const x of [320, 640, 960]) {
      shape(slide, pptx, 'line', {
        x: inPx(x),
        y: inPx(0),
        w: 0,
        h: inPx(720),
        line: { color: hex(theme.line), width: 0.5, transparency: 55 },
      });
    }
    shape(slide, pptx, 'rect', {
      x: inPx(88),
      y: inPx(44),
      w: inPx(9),
      h: inPx(9),
      fill: { color: hex(theme.accent) },
      line: { color: hex(theme.accent), width: 0 },
    });
  } else if (theme.motif === 'swiss') {
    shape(slide, pptx, 'rect', {
      x: 0,
      y: 0,
      w: inPx(12),
      h: inPx(720),
      fill: { color: hex(theme.accent) },
      line: { color: hex(theme.accent), width: 0 },
    });
    shape(slide, pptx, 'rect', {
      x: inPx(1148),
      y: 0,
      w: inPx(132),
      h: inPx(132),
      fill: { color: hex(theme.accent2), transparency: 18 },
      line: { color: hex(theme.accent2), width: 0 },
    });
  } else if (theme.motif === 'noir') {
    shape(slide, pptx, 'rect', {
      x: inPx(24),
      y: inPx(24),
      w: inPx(1232),
      h: inPx(672),
      fill: { color: hex(theme.bg), transparency: 100 },
      line: { color: hex(theme.accent), width: 0.75, transparency: 40 },
    });
    shape(slide, pptx, 'ellipse', {
      x: inPx(980),
      y: inPx(-160),
      w: inPx(460),
      h: inPx(460),
      fill: { color: hex(theme.accent), transparency: 92 },
      line: { color: hex(theme.accent), width: 0.5, transparency: 100 },
    });
  } else if (theme.motif === 'organic') {
    shape(slide, pptx, 'ellipse', {
      x: inPx(1010),
      y: inPx(80),
      w: inPx(330),
      h: inPx(330),
      fill: { color: hex(theme.accent), transparency: 92 },
      line: { color: hex(theme.accent), width: 0.75, transparency: 55 },
    });
    shape(slide, pptx, 'line', {
      x: inPx(88),
      y: inPx(660),
      w: inPx(240),
      h: 0,
      line: { color: hex(theme.accent2), width: 1 },
    });
  } else {
    shape(slide, pptx, 'rect', {
      x: 0,
      y: 0,
      w: inPx(18),
      h: inPx(720),
      fill: { color: hex(theme.accent), transparency: 10 },
      line: { color: hex(theme.accent), width: 0 },
    });
    shape(slide, pptx, 'ellipse', {
      x: inPx(-120),
      y: inPx(560),
      w: inPx(280),
      h: inPx(280),
      fill: { color: hex(theme.accent2), transparency: 92 },
      line: { color: hex(theme.accent2), width: 0.5, transparency: 100 },
    });
  }

  if (variant === 'section') {
    shape(slide, pptx, 'rect', {
      x: inPx(1030),
      y: inPx(190),
      w: inPx(170),
      h: inPx(340),
      fill: { color: hex(theme.accent), transparency: theme.dark ? 70 : 90 },
      line: { color: hex(theme.accent), width: 0 },
    });
  }
}

function addTitle(
  slide: Slide,
  pptx: Pptx,
  theme: ThemeTokens,
  value: string,
  opts: { y?: number; w?: number; size?: number; color?: string; align?: 'left' | 'center' | 'right' } = {},
): void {
  const y = opts.y ?? 84;
  const w = opts.w ?? 1040;
  const base = opts.size ?? 52;
  const size = titleSize(value, base);
  text(slide, value, {
    x: inPx(88),
    y: inPx(y),
    w: inPx(w),
    h: inPx(150),
    fontFace: fontFor(theme, 'title'),
    fontSize: ptPx(size),
    bold: theme.titleFont === 'Arial' || theme.motif === 'swiss',
    color: hex(opts.color ?? theme.text),
    align: opts.align ?? 'left',
    valign: 'top',
    margin: 0,
    breakLine: true,
    lineSpacingMultiple: 1.05,
  });
}

function addEyebrow(
  slide: Slide,
  theme: ThemeTokens,
  value: string | undefined,
  opts: { y?: number; color?: string } = {},
): void {
  if (!value) return;
  text(slide, value.toUpperCase(), {
    x: inPx(88),
    y: inPx(opts.y ?? 62),
    w: inPx(880),
    h: inPx(22),
    fontFace: theme.bodyFont,
    fontSize: ptPx(11),
    bold: true,
    color: hex(opts.color ?? theme.accent),
    charSpacing: 1.6,
    margin: 0,
  });
}

function renderCover(
  slide: Slide,
  pptx: Pptx,
  theme: ThemeTokens,
  data: DeckSlide,
  options: RenderOptions,
  page: number,
  total: number,
): void {
  const image = data.image?.assetId ? options.assetPaths.get(data.image.assetId) : undefined;
  if (image && fs.existsSync(image)) {
    slide.addImage({
      path: image,
      x: inPx(720),
      y: 0,
      w: inPx(560),
      h: inPx(720),
      sizing: { type: 'cover', w: inPx(560), h: inPx(720) },
      altText: data.image?.alt ?? '',
    });
    shape(slide, pptx, 'rect', {
      x: inPx(720),
      y: 0,
      w: inPx(560),
      h: inPx(720),
      fill: { color: hex(theme.bg), transparency: 68 },
      line: { color: hex(theme.bg), width: 0 },
    });
    shape(slide, pptx, 'rect', {
      x: inPx(720),
      y: 0,
      w: inPx(8),
      h: inPx(720),
      fill: { color: hex(theme.accent) },
      line: { color: hex(theme.accent), width: 0 },
    });
  }

  addEyebrow(slide, theme, data.eyebrow || (options.config.scene === 'investor' ? 'INVESTOR PRESENTATION' : 'BUSINESS PRESENTATION'), {
    y: 92,
    color: theme.motif === 'noir' ? theme.accent : theme.accent,
  });
  const titleWidth = image ? 580 : 1010;
  text(slide, data.title, {
    x: inPx(88),
    y: inPx(150),
    w: inPx(titleWidth),
    h: inPx(280),
    fontFace: fontFor(theme, 'title'),
    fontSize: ptPx(titleSize(data.title, 76)),
    bold: theme.motif === 'swiss',
    color: hex(theme.text),
    margin: 0,
    valign: 'top',
    breakLine: true,
    lineSpacingMultiple: 1.02,
  });
  shape(slide, pptx, 'line', {
    x: inPx(88),
    y: inPx(470),
    w: inPx(image ? 500 : 720),
    h: 0,
    line: { color: hex(theme.accent), width: 2 },
  });
  text(slide, data.subtitle || data.body.join('\n') || options.projectTitle, {
    x: inPx(88),
    y: inPx(496),
    w: inPx(image ? 520 : 760),
    h: inPx(96),
    fontFace: theme.bodyFont,
    fontSize: ptPx(21),
    color: hex(theme.muted),
    margin: 0,
    valign: 'top',
    breakLine: true,
    lineSpacingMultiple: 1.2,
  });
  text(slide, 'CONFIDENTIAL  ·  ' + new Date().getFullYear(), {
    x: inPx(88),
    y: inPx(640),
    w: inPx(500),
    h: inPx(20),
    fontFace: theme.bodyFont,
    fontSize: ptPx(9),
    color: hex(theme.muted),
    charSpacing: 1.4,
    margin: 0,
  });
  if (!image) {
    text(slide, String(page).padStart(2, '0'), {
      x: inPx(1070),
      y: inPx(570),
      w: inPx(120),
      h: inPx(100),
      align: 'right',
      fontFace: fontFor(theme, 'display'),
      fontSize: ptPx(76),
      color: hex(theme.line),
      margin: 0,
    });
  }
  // Cover intentionally carries no footer rule.
  if (data.notes) slide.addNotes(data.notes);
}

function renderAgenda(
  slide: Slide,
  pptx: Pptx,
  theme: ThemeTokens,
  data: DeckSlide,
  options: RenderOptions,
  page: number,
  total: number,
): void {
  addEyebrow(slide, theme, data.eyebrow || 'CONTENTS');
  addTitle(slide, pptx, theme, data.title, { y: 92, size: 48, w: 1000 });
  const items = data.body.length ? data.body : data.points.map((point) => point.title || point.text);
  const startY = 270;
  const rowHeight = Math.min(78, 400 / Math.max(items.length, 1));
  items.slice(0, 6).forEach((item, index) => {
    const y = startY + index * rowHeight;
    text(slide, String(index + 1).padStart(2, '0'), {
      x: inPx(88),
      y: inPx(y),
      w: inPx(64),
      h: inPx(32),
      fontFace: fontFor(theme, 'display'),
      fontSize: ptPx(17),
      color: hex(theme.accent),
      margin: 0,
    });
    text(slide, item, {
      x: inPx(170),
      y: inPx(y - 7),
      w: inPx(860),
      h: inPx(46),
      fontFace: theme.bodyFont,
      fontSize: ptPx(24),
      color: hex(theme.text),
      margin: 0,
      valign: 'middle',
    });
    shape(slide, pptx, 'line', {
      x: inPx(170),
      y: inPx(y + 49),
      w: inPx(1000),
      h: 0,
      line: { color: hex(theme.line), width: 0.5 },
    });
  });
  footer(slide, pptx, theme, options, page, total);
}

function renderSection(
  slide: Slide,
  pptx: Pptx,
  theme: ThemeTokens,
  data: DeckSlide,
  options: RenderOptions,
  page: number,
  total: number,
  index: number,
): void {
  text(slide, String(index + 1).padStart(2, '0'), {
    x: inPx(930),
    y: inPx(170),
    w: inPx(300),
    h: inPx(210),
    fontFace: fontFor(theme, 'display'),
    fontSize: ptPx(154),
    color: hex(theme.accent),
    transparency: 22,
    margin: 0,
    align: 'right',
  } as never);
  addEyebrow(slide, theme, data.eyebrow || `SECTION ${String(index + 1).padStart(2, '0')}`);
  text(slide, data.title, {
    x: inPx(88),
    y: inPx(230),
    w: inPx(860),
    h: inPx(190),
    fontFace: fontFor(theme, 'title'),
    fontSize: ptPx(titleSize(data.title, 66)),
    color: hex(theme.text),
    margin: 0,
    valign: 'top',
    lineSpacingMultiple: 1.05,
  });
  if (data.subtitle) {
    shape(slide, pptx, 'line', {
      x: inPx(88),
      y: inPx(450),
      w: inPx(160),
      h: 0,
      line: { color: hex(theme.accent), width: 2 },
    });
    text(slide, data.subtitle, {
      x: inPx(88),
      y: inPx(472),
      w: inPx(760),
      h: inPx(90),
      fontFace: theme.bodyFont,
      fontSize: ptPx(20),
      color: hex(theme.muted),
      margin: 0,
    });
  }
  footer(slide, pptx, theme, options, page, total);
}

function renderStatement(
  slide: Slide,
  pptx: Pptx,
  theme: ThemeTokens,
  data: DeckSlide,
  options: RenderOptions,
  page: number,
  total: number,
): void {
  addEyebrow(slide, theme, data.eyebrow || 'KEY IDEA');
  text(slide, '“', {
    x: inPx(80),
    y: inPx(112),
    w: inPx(140),
    h: inPx(120),
    fontFace: fontFor(theme, 'display'),
    fontSize: ptPx(120),
    color: hex(theme.accent),
    margin: 0,
  });
  text(slide, data.title, {
    x: inPx(160),
    y: inPx(170),
    w: inPx(950),
    h: inPx(280),
    fontFace: fontFor(theme, 'title'),
    fontSize: ptPx(titleSize(data.title, 62)),
    color: hex(theme.text),
    margin: 0,
    valign: 'top',
    lineSpacingMultiple: 1.0,
  });
  const body = data.subtitle || data.body.join('\n');
  if (body) {
    shape(slide, pptx, 'line', {
      x: inPx(160),
      y: inPx(472),
      w: inPx(100),
      h: 0,
      line: { color: hex(theme.accent), width: 2 },
    });
    text(slide, body, {
      x: inPx(160),
      y: inPx(494),
      w: inPx(880),
      h: inPx(100),
      fontFace: theme.bodyFont,
      fontSize: ptPx(21),
      color: hex(theme.muted),
      margin: 0,
      lineSpacingMultiple: 1.25,
    });
  }
  footer(slide, pptx, theme, options, page, total);
}

function renderBullets(
  slide: Slide,
  pptx: Pptx,
  theme: ThemeTokens,
  data: DeckSlide,
  options: RenderOptions,
  page: number,
  total: number,
): void {
  addEyebrow(slide, theme, data.eyebrow);
  addTitle(slide, pptx, theme, data.title, { y: 84, size: 48, w: 1020 });
  if (data.subtitle) {
    text(slide, data.subtitle, {
      x: inPx(88),
      y: inPx(190),
      w: inPx(940),
      h: inPx(38),
      fontFace: theme.bodyFont,
      fontSize: ptPx(17),
      color: hex(theme.muted),
      margin: 0,
    });
  }
  const items = data.points.length
    ? data.points.map((point) => ({
        title: point.title || '',
        text: point.text,
      }))
    : data.body.map((body) => ({ title: '', text: body }));
  const compact = items.length > 4;
  const startY = data.subtitle ? 260 : contentTop(data);
  const available = 620 - startY;
  const rowGap = available / Math.max(items.length, 1);
  items.slice(0, 6).forEach((item, index) => {
    const y = startY + index * rowGap;
    shape(slide, pptx, 'rect', {
      x: inPx(88),
      y: inPx(y + 6),
      w: inPx(4),
      h: inPx(Math.min(46, rowGap - 18)),
      fill: { color: index === 0 ? hex(theme.accent) : hex(theme.line) },
      line: { color: index === 0 ? hex(theme.accent) : hex(theme.line), width: 0 },
    });
    text(slide, item.title || String(index + 1).padStart(2, '0'), {
      x: inPx(112),
      y: inPx(y),
      w: inPx(compact ? 190 : 220),
      h: inPx(rowGap - 8),
      fontFace: item.title ? theme.bodyFont : fontFor(theme, 'display'),
      fontSize: ptPx(item.title ? (compact ? 17 : 19) : 13),
      bold: Boolean(item.title),
      color: hex(item.title ? theme.text : theme.accent),
      margin: 0,
      valign: 'top',
    });
    text(slide, item.text, {
      x: inPx(compact ? 300 : 340),
      y: inPx(y - 2),
      w: inPx(840),
      h: inPx(rowGap - 10),
      fontFace: theme.bodyFont,
      fontSize: ptPx(compact ? 17 : 20),
      color: hex(theme.text),
      margin: 0,
      valign: 'top',
      lineSpacingMultiple: 1.2,
    });
  });
  footer(slide, pptx, theme, options, page, total);
}

function renderTwoColumn(
  slide: Slide,
  pptx: Pptx,
  theme: ThemeTokens,
  data: DeckSlide,
  options: RenderOptions,
  page: number,
  total: number,
): void {
  addEyebrow(slide, theme, data.eyebrow);
  addTitle(slide, pptx, theme, data.title, { y: 84, size: 46, w: 1000 });
  const columns =
    data.columns.length >= 2
      ? data.columns.slice(0, 2)
      : [
          { title: data.body[0] ? '现状' : '要点 A', body: data.body.slice(0, 2) },
          { title: '方向', body: data.body.slice(2) },
        ];
  const top = 238;
  columns.forEach((column, index) => {
    const x = 88 + index * 552;
    shape(slide, pptx, 'rect', {
      x: inPx(x),
      y: inPx(top),
      w: inPx(510),
      h: inPx(330),
      fill: { color: hex(theme.surface), transparency: theme.dark ? 30 : 42 },
      line: { color: hex(theme.line), width: 0.75 },
    });
    text(slide, String(index + 1).padStart(2, '0'), {
      x: inPx(x + 24),
      y: inPx(top + 22),
      w: inPx(50),
      h: inPx(28),
      fontFace: fontFor(theme, 'display'),
      fontSize: ptPx(13),
      color: hex(theme.accent),
      margin: 0,
    });
    text(slide, column.title, {
      x: inPx(x + 24),
      y: inPx(top + 58),
      w: inPx(460),
      h: inPx(46),
      fontFace: fontFor(theme, 'title'),
      fontSize: ptPx(25),
      bold: theme.motif === 'swiss',
      color: hex(theme.text),
      margin: 0,
    });
    text(slide, column.body.join('\n'), {
      x: inPx(x + 24),
      y: inPx(top + 120),
      w: inPx(460),
      h: inPx(176),
      fontFace: theme.bodyFont,
      fontSize: ptPx(17),
      color: hex(theme.muted),
      margin: 0,
      valign: 'top',
      lineSpacingMultiple: 1.35,
      bullet: { code: '2013' },
    } as never);
  });
  if (data.subtitle) {
    text(slide, data.subtitle, {
      x: inPx(88),
      y: inPx(594),
      w: inPx(1040),
      h: inPx(44),
      fontFace: theme.bodyFont,
      fontSize: ptPx(15),
      color: hex(theme.muted),
      margin: 0,
    });
  }
  footer(slide, pptx, theme, options, page, total);
}

function renderMetrics(
  slide: Slide,
  pptx: Pptx,
  theme: ThemeTokens,
  data: DeckSlide,
  options: RenderOptions,
  page: number,
  total: number,
): void {
  addEyebrow(slide, theme, data.eyebrow);
  addTitle(slide, pptx, theme, data.title, { y: 84, size: 46, w: 1000 });
  const metrics = data.metrics.slice(0, 4);
  const gap = 20;
  const width = (1104 - gap * (metrics.length - 1)) / Math.max(metrics.length, 1);
  metrics.forEach((metric, index) => {
    const x = 88 + index * (width + gap);
    shape(slide, pptx, 'rect', {
      x: inPx(x),
      y: inPx(270),
      w: inPx(width),
      h: inPx(260),
      fill: { color: index === 0 ? hex(theme.accent) : hex(theme.surface) },
      line: { color: index === 0 ? hex(theme.accent) : hex(theme.line), width: 0.75 },
    });
    const color = index === 0 ? hex(theme.bg) : hex(theme.text);
    text(slide, metric.value, {
      x: inPx(x + 22),
      y: inPx(300),
      w: inPx(width - 44),
      h: inPx(78),
      fontFace: fontFor(theme, 'display'),
      fontSize: ptPx(metric.value.length > 7 ? 38 : 48),
      bold: true,
      color,
      margin: 0,
    });
    text(slide, metric.label, {
      x: inPx(x + 22),
      y: inPx(396),
      w: inPx(width - 44),
      h: inPx(52),
      fontFace: theme.bodyFont,
      fontSize: ptPx(16),
      bold: true,
      color,
      margin: 0,
    });
    if (metric.note) {
      text(slide, metric.note, {
        x: inPx(x + 22),
        y: inPx(462),
        w: inPx(width - 44),
        h: inPx(46),
        fontFace: theme.bodyFont,
        fontSize: ptPx(11),
        color: index === 0 ? hex(theme.bg) : hex(theme.muted),
        margin: 0,
        transparency: index === 0 ? 10 : 0,
      } as never);
    }
  });
  if (data.body.length) {
    text(slide, data.body.join('  ·  '), {
      x: inPx(88),
      y: inPx(568),
      w: inPx(1040),
      h: inPx(50),
      fontFace: theme.bodyFont,
      fontSize: ptPx(15),
      color: hex(theme.muted),
      margin: 0,
    });
  }
  footer(slide, pptx, theme, options, page, total);
}

function renderTable(
  slide: Slide,
  pptx: Pptx,
  theme: ThemeTokens,
  data: DeckSlide,
  options: RenderOptions,
  page: number,
  total: number,
): void {
  addEyebrow(slide, theme, data.eyebrow);
  addTitle(slide, pptx, theme, data.title, { y: 76, size: 42, w: 1000 });
  const table = data.table!;
  const rows = [
    table.columns.map((column) => ({
      text: column,
      options: {
        bold: true,
        color: hex(theme.bg),
        fill: { color: hex(theme.text) },
        fontSize: ptPx(12),
      },
    })),
    ...table.rows.map((row, rowIndex) =>
      row.map((cell, columnIndex) => ({
        text: cell,
        options: {
          color: hex(theme.text),
          fill: {
            color:
              rowIndex % 2 === 0
                ? hex(theme.bg)
                : theme.dark
                  ? hex(theme.surface)
                  : hex(theme.surface),
          },
          bold: columnIndex === 0,
          fontSize: ptPx(11),
        },
      })),
    ),
  ];
  const rowCount = table.rows.length + 1;
  const tableHeight = 380;
  slide.addTable(rows as never, {
    x: inPx(88),
    y: inPx(236),
    w: inPx(1104),
    h: inPx(tableHeight),
    colW: table.columns.map((_, index) => inPx(index === 0 ? 260 : 844 / Math.max(table.columns.length - 1, 1))),
    rowH: inPx(Math.min(46, tableHeight / Math.max(rowCount, 1))),
    border: { type: 'solid', color: hex(theme.line), pt: 0.5 },
    fontFace: theme.bodyFont,
    valign: 'middle',
    margin: 5,
    autoPage: false,
  } as never);
  const caption = table.caption || table.source || data.sourceRefs[0];
  if (caption) {
    text(slide, caption, {
      x: inPx(88),
      y: inPx(636),
      w: inPx(1000),
      h: inPx(24),
      fontFace: theme.bodyFont,
      fontSize: ptPx(9),
      color: hex(theme.muted),
      margin: 0,
    });
  }
  footer(slide, pptx, theme, options, page, total);
}

function renderChart(
  slide: Slide,
  pptx: Pptx,
  theme: ThemeTokens,
  data: DeckSlide,
  options: RenderOptions,
  page: number,
  total: number,
): void {
  addEyebrow(slide, theme, data.eyebrow);
  addTitle(slide, pptx, theme, data.title, { y: 76, size: 42, w: 900 });
  const chart = data.chart!;
  const map = {
    bar: pptx.ChartType.bar,
    line: pptx.ChartType.line,
    pie: pptx.ChartType.pie,
    doughnut: pptx.ChartType.doughnut,
  } as const;
  const series = chart.series.map((entry) => ({
    name: entry.name,
    labels: chart.categories,
    values: entry.values,
  }));
  slide.addChart(map[chart.type], series, {
    x: inPx(88),
    y: inPx(230),
    w: inPx(760),
    h: inPx(390),
    showTitle: false,
    showLegend: chart.series.length > 1,
    legendPos: 'b',
    legendColor: hex(theme.muted),
    legendFontFace: theme.bodyFont,
    legendFontSize: ptPx(10),
    chartColors: [hex(theme.accent), hex(theme.accent2), hex(theme.muted)],
    showValue: chart.type !== 'line',
    dataLabelColor: hex(theme.text),
    dataLabelFontFace: theme.bodyFont,
    dataLabelFontSize: ptPx(9),
    dataLabelPosition: chart.type === 'pie' || chart.type === 'doughnut' ? 'bestFit' : 'outEnd',
    showPercent: chart.type === 'pie' || chart.type === 'doughnut',
    showCategoryName: false,
    catAxisLabelColor: hex(theme.muted),
    catAxisLabelFontFace: theme.bodyFont,
    catAxisLabelFontSize: ptPx(9),
    catAxisLineShow: false,
    valAxisLabelColor: hex(theme.muted),
    valAxisLabelFontFace: theme.bodyFont,
    valAxisLabelFontSize: ptPx(9),
    valGridLine: { color: hex(theme.line), style: 'solid', size: 0.5 },
    catGridLine: { style: 'none' },
    valAxisLineShow: false,
    barGapWidthPct: 55,
    lineSize: 2.25,
    lineSmooth: false,
    showMarker: chart.type === 'line',
    markerSize: 5,
  } as never);
  const insightTop = 240;
  text(slide, '读数', {
    x: inPx(890),
    y: inPx(insightTop),
    w: inPx(280),
    h: inPx(24),
    fontFace: theme.bodyFont,
    fontSize: ptPx(10),
    bold: true,
    color: hex(theme.accent),
    charSpacing: 1.2,
    margin: 0,
  });
  const insight = data.body.length
    ? data.body
    : data.points.map((point) => (point.title ? `${point.title}：${point.text}` : point.text));
  text(slide, insight.join('\n\n'), {
    x: inPx(890),
    y: inPx(insightTop + 34),
    w: inPx(300),
    h: inPx(290),
    fontFace: theme.bodyFont,
    fontSize: ptPx(14),
    color: hex(theme.text),
    margin: 0,
    valign: 'top',
    lineSpacingMultiple: 1.3,
  });
  const source = chart.source || data.sourceRefs[0] || chart.unit;
  if (source) {
    text(slide, source, {
      x: inPx(88),
      y: inPx(632),
      w: inPx(740),
      h: inPx(24),
      fontFace: theme.bodyFont,
      fontSize: ptPx(9),
      color: hex(theme.muted),
      margin: 0,
    });
  }
  footer(slide, pptx, theme, options, page, total);
}

function renderFlow(
  slide: Slide,
  pptx: Pptx,
  theme: ThemeTokens,
  data: DeckSlide,
  options: RenderOptions,
  page: number,
  total: number,
): void {
  addEyebrow(slide, theme, data.eyebrow);
  addTitle(slide, pptx, theme, data.title, { y: 76, size: 42, w: 960 });
  const flow = data.flow!;
  const steps = flow.steps.slice(0, 6);
  if (flow.direction === 'vertical') {
    const startY = 220;
    const stepH = 68;
    steps.forEach((step, index) => {
      const y = startY + index * (stepH + 14);
      shape(slide, pptx, 'roundRect', {
        x: inPx(88),
        y: inPx(y),
        w: inPx(880),
        h: inPx(stepH),
        fill: { color: hex(theme.surface), transparency: theme.dark ? 24 : 30 },
        line: { color: hex(theme.line), width: 0.75 },
        rectRadius: 0.03,
      });
      text(slide, String(index + 1).padStart(2, '0'), {
        x: inPx(108),
        y: inPx(y + 18),
        w: inPx(45),
        h: inPx(28),
        fontFace: fontFor(theme, 'display'),
        fontSize: ptPx(14),
        color: hex(theme.accent),
        margin: 0,
      });
      text(slide, step.title, {
        x: inPx(170),
        y: inPx(y + 14),
        w: inPx(740),
        h: inPx(24),
        fontFace: theme.bodyFont,
        fontSize: ptPx(16),
        bold: true,
        color: hex(theme.text),
        margin: 0,
      });
      if (step.text) {
        text(slide, step.text, {
          x: inPx(170),
          y: inPx(y + 38),
          w: inPx(760),
          h: inPx(20),
          fontFace: theme.bodyFont,
          fontSize: ptPx(10.5),
          color: hex(theme.muted),
          margin: 0,
        });
      }
    });
  } else {
    const gap = 26;
    const width = (1104 - gap * (steps.length - 1)) / Math.max(steps.length, 1);
    const y = 280;
    steps.forEach((step, index) => {
      const x = 88 + index * (width + gap);
      shape(slide, pptx, 'rect', {
        x: inPx(x),
        y: inPx(y),
        w: inPx(width),
        h: inPx(240),
        fill: { color: index === 0 ? hex(theme.accent) : hex(theme.surface) },
        line: { color: index === 0 ? hex(theme.accent) : hex(theme.line), width: 0.75 },
      });
      const color = index === 0 ? hex(theme.bg) : hex(theme.text);
      text(slide, String(index + 1).padStart(2, '0'), {
        x: inPx(x + 20),
        y: inPx(y + 20),
        w: inPx(50),
        h: inPx(24),
        fontFace: fontFor(theme, 'display'),
        fontSize: ptPx(12),
        color: index === 0 ? hex(theme.bg) : hex(theme.accent),
        margin: 0,
      });
      text(slide, step.title, {
        x: inPx(x + 20),
        y: inPx(y + 62),
        w: inPx(width - 40),
        h: inPx(62),
        fontFace: theme.bodyFont,
        fontSize: ptPx(16),
        bold: true,
        color,
        margin: 0,
        valign: 'top',
      });
      if (step.text) {
        text(slide, step.text, {
          x: inPx(x + 20),
          y: inPx(y + 138),
          w: inPx(width - 40),
          h: inPx(72),
          fontFace: theme.bodyFont,
          fontSize: ptPx(11),
          color: index === 0 ? hex(theme.bg) : hex(theme.muted),
          margin: 0,
          valign: 'top',
        });
      }
      if (index < steps.length - 1) {
        shape(slide, pptx, 'rightArrow', {
          x: inPx(x + width + 3),
          y: inPx(y + 108),
          w: inPx(gap - 6),
          h: inPx(20),
          fill: { color: hex(theme.accent) },
          line: { color: hex(theme.accent), width: 0 },
        });
      }
    });
  }
  if (flow.label) {
    text(slide, flow.label, {
      x: inPx(88),
      y: inPx(590),
      w: inPx(900),
      h: inPx(24),
      fontFace: theme.bodyFont,
      fontSize: ptPx(10),
      color: hex(theme.muted),
      margin: 0,
    });
  }
  footer(slide, pptx, theme, options, page, total);
}

function renderImage(
  slide: Slide,
  pptx: Pptx,
  theme: ThemeTokens,
  data: DeckSlide,
  options: RenderOptions,
  page: number,
  total: number,
): void {
  const assetPath = data.image?.assetId ? options.assetPaths.get(data.image.assetId) : undefined;
  const hasImage = assetPath && fs.existsSync(assetPath);
  if (hasImage) {
    slide.addImage({
      path: assetPath,
      x: inPx(676),
      y: inPx(0),
      w: inPx(604),
      h: inPx(720),
      sizing:
        data.image?.fit === 'contain'
          ? { type: 'contain', w: inPx(604), h: inPx(720) }
          : { type: 'cover', w: inPx(604), h: inPx(720) },
      altText: data.image?.alt ?? '',
    });
  } else {
    shape(slide, pptx, 'rect', {
      x: inPx(676),
      y: 0,
      w: inPx(604),
      h: inPx(720),
      fill: { color: hex(theme.surface) },
      line: { color: hex(theme.line), width: 0.75 },
    });
  }
  shape(slide, pptx, 'rect', {
    x: 0,
    y: 0,
    w: inPx(650),
    h: inPx(720),
    fill: { color: hex(theme.bg) },
    line: { color: hex(theme.bg), width: 0 },
  });
  addEyebrow(slide, theme, data.eyebrow || 'VISUAL NOTE');
  text(slide, data.title, {
    x: inPx(88),
    y: inPx(170),
    w: inPx(500),
    h: inPx(220),
    fontFace: fontFor(theme, 'title'),
    fontSize: ptPx(titleSize(data.title, 48)),
    color: hex(theme.text),
    margin: 0,
    valign: 'top',
    lineSpacingMultiple: 1.05,
  });
  const body = data.subtitle || data.body.join('\n');
  if (body) {
    text(slide, body, {
      x: inPx(88),
      y: inPx(424),
      w: inPx(500),
      h: inPx(100),
      fontFace: theme.bodyFont,
      fontSize: ptPx(16),
      color: hex(theme.muted),
      margin: 0,
      valign: 'top',
      lineSpacingMultiple: 1.3,
    });
  }
  if (data.image?.caption) {
    text(slide, data.image.caption, {
      x: inPx(88),
      y: inPx(560),
      w: inPx(500),
      h: inPx(50),
      fontFace: theme.bodyFont,
      fontSize: ptPx(10),
      color: hex(theme.muted),
      margin: 0,
    });
  }
  footer(slide, pptx, theme, {
    ...options,
    brandFooter: options.brandFooter,
  }, page, total);
}

function renderComparison(
  slide: Slide,
  pptx: Pptx,
  theme: ThemeTokens,
  data: DeckSlide,
  options: RenderOptions,
  page: number,
  total: number,
): void {
  addEyebrow(slide, theme, data.eyebrow || 'COMPARISON');
  addTitle(slide, pptx, theme, data.title, { y: 80, size: 44, w: 1000 });
  const columns =
    data.columns.length >= 2
      ? data.columns.slice(0, 2)
      : [
          { title: '过去', body: data.body.slice(0, 2) },
          { title: '现在', body: data.body.slice(2) },
        ];
  const labels = ['A', 'B'];
  columns.forEach((column, index) => {
    const x = 88 + index * 552;
    shape(slide, pptx, 'rect', {
      x: inPx(x),
      y: inPx(232),
      w: inPx(510),
      h: inPx(6),
      fill: { color: index === 0 ? hex(theme.muted) : hex(theme.accent) },
      line: { color: index === 0 ? hex(theme.muted) : hex(theme.accent), width: 0 },
    });
    text(slide, labels[index], {
      x: inPx(x),
      y: inPx(256),
      w: inPx(52),
      h: inPx(42),
      fontFace: fontFor(theme, 'display'),
      fontSize: ptPx(26),
      color: index === 0 ? hex(theme.muted) : hex(theme.accent),
      margin: 0,
    });
    text(slide, column.title, {
      x: inPx(x + 56),
      y: inPx(260),
      w: inPx(440),
      h: inPx(42),
      fontFace: theme.bodyFont,
      fontSize: ptPx(20),
      bold: true,
      color: hex(theme.text),
      margin: 0,
    });
    text(slide, column.body.join('\n'), {
      x: inPx(x + 56),
      y: inPx(320),
      w: inPx(440),
      h: inPx(210),
      fontFace: theme.bodyFont,
      fontSize: ptPx(16),
      color: hex(theme.muted),
      margin: 0,
      valign: 'top',
      lineSpacingMultiple: 1.4,
      bullet: { code: '2013' },
    } as never);
  });
  footer(slide, pptx, theme, options, page, total);
}

function renderTimeline(
  slide: Slide,
  pptx: Pptx,
  theme: ThemeTokens,
  data: DeckSlide,
  options: RenderOptions,
  page: number,
  total: number,
): void {
  addEyebrow(slide, theme, data.eyebrow || 'ROADMAP');
  addTitle(slide, pptx, theme, data.title, { y: 80, size: 44, w: 980 });
  const items = (data.timeline ?? []).slice(0, 6);
  const lineY = 356;
  shape(slide, pptx, 'line', {
    x: inPx(96),
    y: inPx(lineY),
    w: inPx(1088),
    h: 0,
    line: { color: hex(theme.line), width: 1.25 },
  });
  items.forEach((item, index) => {
    const spacing = 1088 / Math.max(items.length, 1);
    const x = 96 + spacing * index + spacing / 2;
    shape(slide, pptx, 'ellipse', {
      x: inPx(x - 7),
      y: inPx(lineY - 7),
      w: inPx(14),
      h: inPx(14),
      fill: { color: index === 0 ? hex(theme.accent) : hex(theme.bg) },
      line: { color: hex(theme.accent), width: 1.5 },
    });
    const top = index % 2 === 0;
    text(slide, item.label, {
      x: inPx(x - spacing / 2 + 10),
      y: inPx(top ? lineY - 100 : lineY + 40),
      w: inPx(spacing - 20),
      h: inPx(24),
      fontFace: fontFor(theme, 'display'),
      fontSize: ptPx(10),
      color: hex(theme.accent),
      margin: 0,
      align: 'center',
    });
    text(slide, item.title, {
      x: inPx(x - spacing / 2 + 10),
      y: inPx(top ? lineY - 74 : lineY + 64),
      w: inPx(spacing - 20),
      h: inPx(44),
      fontFace: theme.bodyFont,
      fontSize: ptPx(14),
      bold: true,
      color: hex(theme.text),
      margin: 0,
      align: 'center',
    });
    if (item.text) {
      text(slide, item.text, {
        x: inPx(x - spacing / 2 + 10),
        y: inPx(top ? lineY - 28 : lineY + 110),
        w: inPx(spacing - 20),
        h: inPx(36),
        fontFace: theme.bodyFont,
        fontSize: ptPx(9.5),
        color: hex(theme.muted),
        margin: 0,
        align: 'center',
      });
    }
  });
  footer(slide, pptx, theme, options, page, total);
}

function renderClosing(
  slide: Slide,
  pptx: Pptx,
  theme: ThemeTokens,
  data: DeckSlide,
  options: RenderOptions,
  page: number,
  total: number,
): void {
  shape(slide, pptx, 'rect', {
    x: 0,
    y: 0,
    w: inPx(1280),
    h: inPx(720),
    fill: { color: hex(theme.dark ? theme.surface : theme.text) },
    line: { color: hex(theme.dark ? theme.surface : theme.text), width: 0 },
  });
  addEyebrow(slide, theme, data.eyebrow || 'NEXT', { y: 112, color: theme.accent });
  text(slide, data.title, {
    x: inPx(88),
    y: inPx(190),
    w: inPx(950),
    h: inPx(200),
    fontFace: fontFor(theme, 'title'),
    fontSize: ptPx(titleSize(data.title, 66)),
    color: hex(theme.dark ? theme.text : theme.bg),
    margin: 0,
    valign: 'top',
    lineSpacingMultiple: 1.05,
  });
  const body = data.subtitle || data.body.join('\n');
  if (body) {
    text(slide, body, {
      x: inPx(88),
      y: inPx(430),
      w: inPx(760),
      h: inPx(90),
      fontFace: theme.bodyFont,
      fontSize: ptPx(20),
      color: hex(theme.dark ? theme.muted : theme.surface),
      margin: 0,
      lineSpacingMultiple: 1.3,
    });
  }
  shape(slide, pptx, 'line', {
    x: inPx(88),
    y: inPx(590),
    w: inPx(1104),
    h: 0,
    line: { color: hex(theme.dark ? theme.line : theme.muted), width: 0.75 },
  });
  text(slide, 'THANK YOU  ·  ' + (options.brandFooter || options.projectTitle), {
    x: inPx(88),
    y: inPx(612),
    w: inPx(800),
    h: inPx(24),
    fontFace: theme.bodyFont,
    fontSize: ptPx(10),
    color: hex(theme.dark ? theme.muted : theme.surface),
    charSpacing: 1,
    margin: 0,
  });
  text(slide, `${String(page).padStart(2, '0')} / ${String(total).padStart(2, '0')}`, {
    x: inPx(1120),
    y: inPx(612),
    w: inPx(72),
    h: inPx(24),
    fontFace: fontFor(theme, 'display'),
    fontSize: ptPx(10),
    color: hex(theme.dark ? theme.muted : theme.surface),
    align: 'right',
    margin: 0,
  });
  if (data.notes) slide.addNotes(data.notes);
}

function renderOne(
  slide: Slide,
  pptx: Pptx,
  theme: ThemeTokens,
  data: DeckSlide,
  options: RenderOptions,
  page: number,
  total: number,
  index: number,
): void {
  slide.background = { color: hex(theme.bg) };
  motif(slide, pptx, theme, data.layout === 'section' ? 'section' : data.layout === 'cover' ? 'cover' : 'content');
  switch (data.layout) {
    case 'cover':
      return renderCover(slide, pptx, theme, data, options, page, total);
    case 'agenda':
      return renderAgenda(slide, pptx, theme, data, options, page, total);
    case 'section':
      return renderSection(slide, pptx, theme, data, options, page, total, index);
    case 'statement':
      return renderStatement(slide, pptx, theme, data, options, page, total);
    case 'two-column':
      return renderTwoColumn(slide, pptx, theme, data, options, page, total);
    case 'metrics':
      return renderMetrics(slide, pptx, theme, data, options, page, total);
    case 'table':
      return renderTable(slide, pptx, theme, data, options, page, total);
    case 'chart':
      return renderChart(slide, pptx, theme, data, options, page, total);
    case 'flow':
      return renderFlow(slide, pptx, theme, data, options, page, total);
    case 'image':
      return renderImage(slide, pptx, theme, data, options, page, total);
    case 'comparison':
      return renderComparison(slide, pptx, theme, data, options, page, total);
    case 'timeline':
      return renderTimeline(slide, pptx, theme, data, options, page, total);
    case 'closing':
      return renderClosing(slide, pptx, theme, data, options, page, total);
    case 'bullets':
    default:
      return renderBullets(slide, pptx, theme, data, options, page, total);
  }
}

export interface ExportInput {
  projectTitle: string;
  config: DeckConfig;
  themeId: string;
  theme?: ThemeTokens;
  slides: DeckSlide[];
  assets: ProjectAsset[];
  assetPaths?: Map<string, string>;
  brandFooter?: string;
  logoPath?: string;
  author?: string;
  company?: string;
}

export async function buildPptx(input: ExportInput, outputPath: string): Promise<{ bytes: number; slideCount: number }> {
  if (input.slides.length === 0) {
    throw new Error('没有可导出的页面。');
  }
  const theme = input.theme ?? getTheme(input.themeId);
  // PptxGenJS ships an ESM build that Netlify's function bundler externalizes
  // and then loads from a CJS context. Use its CommonJS entry explicitly.
  const require = createRequire(import.meta.url);
  const PptxGenJS = require('pptxgenjs') as any;
  const pptx = new PptxGenJS() as any;
  pptx.layout = 'LAYOUT_WIDE';
  pptx.author = input.author || 'AI PPT Studio';
  pptx.company = input.company || 'AI PPT Studio';
  pptx.title = input.projectTitle;
  pptx.subject = 'AI-generated presentation';
  pptx.theme = {
    headFontFace: theme.titleFont,
    bodyFontFace: theme.bodyFont,
  };
  pptx.defineLayout({ name: 'AI_PPT_16_9', width: inPx(SLIDE_W), height: inPx(SLIDE_H) });
  pptx.layout = 'AI_PPT_16_9';

  // Public asset records intentionally omit disk paths. The export service
  // resolves image files and passes them in through this map.
  const options: RenderOptions = {
    projectTitle: input.projectTitle,
    config: input.config,
    brandFooter: input.brandFooter,
    logoPath: input.logoPath,
    assetPaths: input.assetPaths ?? new Map(),
    assets: input.assets,
  };

  input.slides.forEach((deckSlide, index) => {
    const slide = pptx.addSlide();
    renderOne(slide, pptx, theme, deckSlide, options, index + 1, input.slides.length, index);
    const notes = [
      deckSlide.notes,
      deckSlide.sourceRefs.length > 0 ? `资料来源：${deckSlide.sourceRefs.join('；')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    if (notes) slide.addNotes(notes);
  });

  await fs.promises.mkdir(path.dirname(outputPath), { recursive: true });
  await pptx.writeFile({ fileName: outputPath });
  const stat = await fs.promises.stat(outputPath);
  return { bytes: stat.size, slideCount: input.slides.length };
}
