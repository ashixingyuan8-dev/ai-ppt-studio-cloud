import type { ThemeTokens } from '../shared/types.js';
import { getTheme, THEMES } from '../shared/themes.js';

const BUILTIN_IDS = new Set(THEMES.map((theme) => theme.id));

const HEX = /^#[0-9a-fA-F]{6}$/;
const FONTS = new Set([
  'Arial',
  'Arial Black',
  'Calibri',
  'Cambria',
  'DengXian',
  'Georgia',
  'Microsoft YaHei',
  'Microsoft YaHei Light',
  'Segoe UI',
  'SimSun',
  'Times New Roman',
]);

const MOTIFS = new Set(['editorial', 'grid', 'organic', 'swiss', 'noir', 'warm']);

function text(value: unknown, fallback: string, max = 120): string {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : fallback;
}

function color(value: unknown, fallback: string): string {
  return typeof value === 'string' && HEX.test(value) ? value : fallback;
}

function font(value: unknown, fallback: string): string {
  return typeof value === 'string' && FONTS.has(value) ? value : fallback;
}

export function sanitizeTheme(raw: unknown, fallbackId = 'ink-ivory'): ThemeTokens {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const requestedId = text(source.id, fallbackId, 64);
  const fallback = getTheme(BUILTIN_IDS.has(requestedId) ? requestedId : fallbackId);
  const id = requestedId.replace(/[^a-zA-Z0-9_-]/g, '') || fallback.id;
  const motif = typeof source.motif === 'string' && MOTIFS.has(source.motif) ? source.motif : fallback.motif;
  return {
    id,
    name: text(source.name, fallback.name, 60),
    nameEn: text(source.nameEn, fallback.nameEn, 60),
    description: text(source.description, fallback.description, 240),
    category: text(source.category, fallback.category, 40),
    dark: typeof source.dark === 'boolean' ? source.dark : fallback.dark,
    bg: color(source.bg, fallback.bg),
    surface: color(source.surface, fallback.surface),
    text: color(source.text, fallback.text),
    muted: color(source.muted, fallback.muted),
    accent: color(source.accent, fallback.accent),
    accent2: color(source.accent2, fallback.accent2),
    line: color(source.line, fallback.line),
    titleFont: font(source.titleFont, fallback.titleFont),
    bodyFont: font(source.bodyFont, fallback.bodyFont),
    displayFont: font(source.displayFont, fallback.displayFont),
    motif: motif as ThemeTokens['motif'],
    ...(BUILTIN_IDS.has(id) ? {} : { id: id.startsWith('brand_') ? id : `brand_${id}` }),
  };
}
