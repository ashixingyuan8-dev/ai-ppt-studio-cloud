/**
 * Shared domain contracts used by the web client, API server and PPTX renderer.
 * Keep this module free of Node-only imports so it can be bundled for the browser.
 */

export type Language = 'zh' | 'en' | 'bilingual';
export type ProjectStatus = 'draft' | 'outlining' | 'outline_ready' | 'generating' | 'ready' | 'error';
export type Scene = 'general' | 'sales' | 'investor' | 'report' | 'training' | 'product' | 'proposal';
export type ChartKind = 'bar' | 'line' | 'pie' | 'doughnut';

export const SLIDE_LAYOUTS = [
  'cover',
  'agenda',
  'section',
  'statement',
  'bullets',
  'two-column',
  'metrics',
  'table',
  'chart',
  'flow',
  'image',
  'comparison',
  'timeline',
  'closing',
] as const;

export type SlideLayout = (typeof SLIDE_LAYOUTS)[number];

export interface DeckConfig {
  slideCount: number;
  language: Language;
  scene: Scene;
  audience: string;
  styleId: string;
  tone: string;
  includeNotes: boolean;
}

export interface OutlineSlide {
  title: string;
  purpose: string;
  layoutHint: SlideLayout;
  keyPoints: string[];
  sourceRefs: string[];
}

export interface DeckOutline {
  title: string;
  subtitle: string;
  narrative: string;
  slides: OutlineSlide[];
}

export interface SlidePoint {
  title?: string;
  text: string;
}

export interface SlideColumn {
  title: string;
  body: string[];
}

export interface SlideMetric {
  value: string;
  label: string;
  note?: string;
}

export interface SlideTable {
  columns: string[];
  rows: string[][];
  caption?: string;
  source?: string;
}

export interface SlideChartSeries {
  name: string;
  values: number[];
}

export interface SlideChart {
  type: ChartKind;
  title?: string;
  categories: string[];
  series: SlideChartSeries[];
  unit?: string;
  source?: string;
}

export interface SlideFlowStep {
  title: string;
  text?: string;
}

export interface SlideFlow {
  steps: SlideFlowStep[];
  direction: 'horizontal' | 'vertical';
  label?: string;
}

export interface SlideImage {
  assetId?: string;
  url?: string;
  alt: string;
  caption?: string;
  fit: 'cover' | 'contain';
}

export interface SlideTimelineItem {
  label: string;
  title: string;
  text?: string;
}

export interface DeckSlide {
  id: string;
  layout: SlideLayout;
  eyebrow?: string;
  title: string;
  subtitle?: string;
  body: string[];
  points: SlidePoint[];
  columns: SlideColumn[];
  metrics: SlideMetric[];
  table?: SlideTable;
  chart?: SlideChart;
  flow?: SlideFlow;
  image?: SlideImage;
  timeline?: SlideTimelineItem[];
  notes?: string;
  sourceRefs: string[];
  density: 'airy' | 'normal' | 'dense';
}

export interface ProjectAsset {
  id: string;
  name: string;
  kind: 'pdf' | 'docx' | 'xlsx' | 'csv' | 'txt' | 'image';
  mime: string;
  size: number;
  width?: number;
  height?: number;
  pageCount?: number;
  excerpt: string;
  charCount: number;
  ocrUsed?: boolean;
  createdAt: string;
}

export interface ValidationIssue {
  id: string;
  severity: 'error' | 'warning' | 'info';
  code:
    | 'text_overflow'
    | 'overlap'
    | 'image_distortion'
    | 'unverified_number'
    | 'missing_source'
    | 'density'
    | 'missing_content'
    | 'table_size'
    | 'chart_data';
  message: string;
  slideId?: string;
  field?: string;
}

export interface Project {
  id: string;
  title: string;
  prompt: string;
  config: DeckConfig;
  status: ProjectStatus;
  themeId: string;
  theme: ThemeTokens;
  outline: DeckOutline | null;
  slides: DeckSlide[];
  assets: ProjectAsset[];
  warnings: ValidationIssue[];
  error: string | null;
  progress: {
    stage: string;
    completed: number;
    total: number;
    message: string;
  } | null;
  createdAt: string;
  updatedAt: string;
  exportedAt: string | null;
  thumbnail?: string | null;
}

export interface ProjectSummary {
  id: string;
  title: string;
  status: ProjectStatus;
  themeId: string;
  theme: ThemeTokens;
  slideCount: number;
  language: Language;
  scene: Scene;
  updatedAt: string;
  createdAt: string;
  exportedAt: string | null;
  thumbnail?: string | null;
}

export interface ThemeTokens {
  id: string;
  name: string;
  nameEn: string;
  description: string;
  category: string;
  dark: boolean;
  bg: string;
  surface: string;
  text: string;
  muted: string;
  accent: string;
  accent2: string;
  line: string;
  titleFont: string;
  bodyFont: string;
  displayFont: string;
  motif: 'editorial' | 'grid' | 'organic' | 'swiss' | 'noir' | 'warm';
}

export interface TemplateRecord {
  id: string;
  name: string;
  description: string;
  theme: ThemeTokens;
  builtin: boolean;
  createdAt: string;
}

export interface BrandKit {
  id: string;
  name: string;
  logoAssetId: string | null;
  theme: ThemeTokens;
  footer: string;
  updatedAt: string;
}

export interface User {
  id: string;
  email: string;
  name: string;
  role: 'owner' | 'member';
  createdAt: string;
}

export interface UsageSummary {
  dailyUsed: number;
  dailyLimit: number;
  monthlySlidesUsed: number;
  monthlySlideLimit: number;
  aiCalls: number;
  resetAt: string;
}

export interface AuthStatus {
  authenticated: boolean;
  setupRequired: boolean;
  registrationOpen: boolean;
  user?: User;
  usage?: UsageSummary;
  aiConfigured: boolean;
}
