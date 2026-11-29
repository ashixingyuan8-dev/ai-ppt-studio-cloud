import { randomUUID } from 'node:crypto';
import type {
  DeckConfig,
  DeckOutline,
  DeckSlide,
  OutlineSlide,
  ProjectAsset,
  SlideChart,
  SlideColumn,
  SlideFlow,
  SlideImage,
  SlideLayout,
  SlideMetric,
  SlidePoint,
  SlideTable,
  SlideTimelineItem,
} from '../shared/types.js';
import { SLIDE_LAYOUTS } from '../shared/types.js';

const MAX_BODY = 7;
const MAX_POINTS = 6;
const MAX_METRICS = 4;
const MAX_FLOW = 6;
const MAX_TIMELINE = 6;
const MAX_TABLE_ROWS = 12;
const MAX_TABLE_COLUMNS = 6;
const MAX_CATEGORIES = 12;
const MAX_SERIES = 3;

function stringValue(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.replace(/\u0000/g, '').trim().slice(0, max) : '';
}

function stringArray(value: unknown, maxItems: number, maxLength = 300): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => stringValue(item, maxLength))
    .filter(Boolean)
    .slice(0, maxItems);
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function isLayout(value: unknown): value is SlideLayout {
  return typeof value === 'string' && (SLIDE_LAYOUTS as readonly string[]).includes(value);
}

export function fallbackLayout(layout: SlideLayout, slide: DeckSlide): SlideLayout {
  if (layout === 'image' && !slide.image) return 'statement';
  if (layout === 'table' && !slide.table) return 'bullets';
  if (layout === 'chart' && !slide.chart) return 'bullets';
  if (layout === 'flow' && !slide.flow) return 'bullets';
  if (layout === 'metrics' && slide.metrics.length < 2) return 'bullets';
  if (layout === 'timeline' && (slide.timeline?.length ?? 0) < 2) return 'bullets';
  if (layout === 'comparison' && slide.columns.length < 2) return 'two-column';
  return layout;
}

export function normalizeOutline(raw: unknown, config: DeckConfig): DeckOutline {
  const record = objectValue(raw);
  const slidesRaw = Array.isArray(record.slides) ? record.slides : [];
  const slides: OutlineSlide[] = slidesRaw.slice(0, 30).map((item) => {
    const slide = objectValue(item);
    const layoutHint = isLayout(slide.layoutHint) ? slide.layoutHint : 'bullets';
    return {
      title: stringValue(slide.title, 120) || '未命名页面',
      purpose: stringValue(slide.purpose, 300),
      layoutHint,
      keyPoints: stringArray(slide.keyPoints, 5, 240),
      sourceRefs: stringArray(slide.sourceRefs, 8, 160),
    };
  });
  return {
    title: stringValue(record.title, 140) || '未命名演示',
    subtitle: stringValue(record.subtitle, 240),
    narrative: stringValue(record.narrative, 800),
    slides,
  };
}

export function normalizeGeneratedSlide(
  raw: unknown,
  fallback: OutlineSlide,
  assets: ProjectAsset[],
  forcedId?: string,
): DeckSlide {
  const record = objectValue(raw);
  const layout: SlideLayout = isLayout(record.layout) ? record.layout : fallback.layoutHint;
  const pointsRaw = Array.isArray(record.points) ? record.points : [];
  const points: SlidePoint[] = pointsRaw
    .slice(0, MAX_POINTS)
    .map((item) => {
      const point = objectValue(item);
      return {
        title: stringValue(point.title, 80) || undefined,
        text: stringValue(point.text, 260),
      };
    })
    .filter((point) => point.text);

  const columnsRaw = Array.isArray(record.columns) ? record.columns : [];
  const columns: SlideColumn[] = columnsRaw.slice(0, 2).map((item) => {
    const column = objectValue(item);
    return {
      title: stringValue(column.title, 80) || '要点',
      body: stringArray(column.body, 3, 220),
    };
  });

  const metricsRaw = Array.isArray(record.metrics) ? record.metrics : [];
  const metrics: SlideMetric[] = metricsRaw
    .slice(0, MAX_METRICS)
    .map((item) => {
      const metric = objectValue(item);
      return {
        value: stringValue(metric.value, 30),
        label: stringValue(metric.label, 80),
        note: stringValue(metric.note, 120) || undefined,
      };
    })
    .filter((metric) => metric.value && metric.label);

  const timelineRaw = Array.isArray(record.timeline) ? record.timeline : [];
  const timeline: SlideTimelineItem[] = timelineRaw
    .slice(0, MAX_TIMELINE)
    .map((item) => {
      const entry = objectValue(item);
      return {
        label: stringValue(entry.label, 40),
        title: stringValue(entry.title, 80),
        text: stringValue(entry.text, 180) || undefined,
      };
    })
    .filter((entry) => entry.title);

  let table: SlideTable | undefined;
  if (record.table && typeof record.table === 'object') {
    const rawTable = objectValue(record.table);
    const columnsRaw2 = stringArray(rawTable.columns, MAX_TABLE_COLUMNS, 80);
    const rowsRaw = Array.isArray(rawTable.rows) ? rawTable.rows : [];
    if (columnsRaw2.length >= 2) {
      const rows = rowsRaw
        .slice(0, MAX_TABLE_ROWS)
        .map((row) => {
          const cells = Array.isArray(row) ? row : [];
          return columnsRaw2.map((_, index) => stringValue(cells[index], 120));
        })
        .filter((row) => row.some(Boolean));
      if (rows.length) {
        table = {
          columns: columnsRaw2,
          rows,
          caption: stringValue(rawTable.caption, 180) || undefined,
          source: stringValue(rawTable.source, 180) || undefined,
        };
      }
    }
  }

  let chart: SlideChart | undefined;
  if (record.chart && typeof record.chart === 'object') {
    const rawChart = objectValue(record.chart);
    const categories = stringArray(rawChart.categories, MAX_CATEGORIES, 60);
    const seriesRaw = Array.isArray(rawChart.series) ? rawChart.series : [];
    const series = seriesRaw
      .slice(0, MAX_SERIES)
      .map((item) => {
        const entry = objectValue(item);
        const values = Array.isArray(entry.values)
          ? entry.values.map((value) => Number(value)).filter((value) => Number.isFinite(value))
          : [];
        return {
          name: stringValue(entry.name, 60) || '数据',
          values: values.slice(0, categories.length),
        };
      })
      .filter((entry) => entry.values.length === categories.length && entry.values.length > 0);
    const type = ['bar', 'line', 'pie', 'doughnut'].includes(String(rawChart.type))
      ? (rawChart.type as SlideChart['type'])
      : 'bar';
    if (categories.length >= 2 && series.length > 0) {
      chart = {
        type,
        title: stringValue(rawChart.title, 120) || undefined,
        categories,
        series,
        unit: stringValue(rawChart.unit, 30) || undefined,
        source: stringValue(rawChart.source, 160) || undefined,
      };
    }
  }

  let flow: SlideFlow | undefined;
  if (record.flow && typeof record.flow === 'object') {
    const rawFlow = objectValue(record.flow);
    const stepsRaw = Array.isArray(rawFlow.steps) ? rawFlow.steps : [];
    const steps = stepsRaw
      .slice(0, MAX_FLOW)
      .map((item) => {
        const step = objectValue(item);
        return {
          title: stringValue(step.title, 60),
          text: stringValue(step.text, 160) || undefined,
        };
      })
      .filter((step) => step.title);
    if (steps.length >= 2) {
      flow = {
        steps,
        direction: rawFlow.direction === 'vertical' ? 'vertical' : 'horizontal',
        label: stringValue(rawFlow.label, 80) || undefined,
      };
    }
  }

  let image: SlideImage | undefined;
  if (record.image && typeof record.image === 'object') {
    const rawImage = objectValue(record.image);
    const declaredId = stringValue(rawImage.assetId, 120);
    const selected = assets.find((asset) => asset.id === declaredId) ?? assets.find((asset) => asset.kind === 'image');
    if (selected) {
      image = {
        assetId: selected.id,
        alt: stringValue(rawImage.alt, 180) || selected.name,
        caption: stringValue(rawImage.caption, 180) || undefined,
        fit: rawImage.fit === 'contain' ? 'contain' : 'cover',
      };
    }
  }

  const slide: DeckSlide = {
    id: forcedId || `sld_${randomUUID()}`,
    layout,
    eyebrow: stringValue(record.eyebrow, 80) || undefined,
    title: stringValue(record.title, 160) || fallback.title,
    subtitle: stringValue(record.subtitle, 300) || undefined,
    body: stringArray(record.body, MAX_BODY, 300),
    points,
    columns,
    metrics,
    table,
    chart,
    flow,
    image,
    timeline,
    notes: stringValue(record.notes, 2000) || undefined,
    sourceRefs: stringArray(record.sourceRefs, 8, 160),
    density: record.density === 'airy' || record.density === 'dense' ? record.density : 'normal',
  };

  if (!slide.body.length && slide.points.length === 0 && fallback.keyPoints.length) {
    slide.body = fallback.keyPoints.slice(0, 5);
  }
  if (slide.points.length === 0 && ['bullets', 'two-column'].includes(slide.layout) && slide.body.length) {
    slide.points = slide.body.map((text) => ({ text }));
  }
  if (layout === 'agenda' && slide.body.length === 0) {
    slide.body = fallback.keyPoints.length ? fallback.keyPoints : ['背景与目标', '核心方案', '执行路径', '下一步'];
  }
  slide.layout = fallbackLayout(layout, slide);
  return slide;
}

export function placeholderSlide(outline: OutlineSlide, index: number, assets: ProjectAsset[]): DeckSlide {
  return normalizeGeneratedSlide(
    {
      layout: outline.layoutHint,
      title: outline.title,
      body: outline.keyPoints,
      sourceRefs: outline.sourceRefs,
      notes: outline.purpose,
      image: assets.find((asset) => asset.kind === 'image')?.id,
    },
    outline,
    assets,
    `sld_${randomUUID()}`,
  );
}

export function compactSlideForPrompt(slide: DeckSlide): Record<string, unknown> {
  return {
    layout: slide.layout,
    eyebrow: slide.eyebrow,
    title: slide.title,
    subtitle: slide.subtitle,
    body: slide.body,
    points: slide.points,
    columns: slide.columns,
    metrics: slide.metrics,
    table: slide.table,
    chart: slide.chart,
    flow: slide.flow,
    timeline: slide.timeline,
    sourceRefs: slide.sourceRefs,
    notes: slide.notes,
    density: slide.density,
  };
}
