import type { DeckSlide, ProjectAsset, ValidationIssue } from '../shared/types.js';

const CJK = /[\u2e80-\u9fff\uf900-\ufaff\uff01-\uff60]/;

function textUnits(text: string): number {
  let units = 0;
  for (const char of text) {
    units += CJK.test(char) ? 1 : 0.56;
  }
  return units;
}

function estimateLines(text: string, widthPx: number, fontSizePx: number): number {
  const unitsPerLine = Math.max(1, widthPx / (fontSizePx * 0.94));
  return Math.max(1, Math.ceil(textUnits(text) / unitsPerLine));
}

function estimateTextHeight(text: string, widthPx: number, fontSizePx: number, lineHeight = 1.35): number {
  return estimateLines(text, widthPx, fontSizePx) * fontSizePx * lineHeight;
}

function issue(
  code: ValidationIssue['code'],
  severity: ValidationIssue['severity'],
  message: string,
  slideId?: string,
  field?: string,
): ValidationIssue {
  return {
    id: `${code}_${slideId ?? 'deck'}_${field ?? Math.random().toString(36).slice(2, 8)}`,
    code,
    severity,
    message,
    slideId,
    field,
  };
}

function slideText(slide: DeckSlide): string {
  const chunks = [
    slide.eyebrow,
    slide.title,
    slide.subtitle,
    ...slide.body,
    ...slide.points.flatMap((point) => [point.title, point.text]),
    ...slide.columns.flatMap((column) => [column.title, ...column.body]),
    ...slide.metrics.flatMap((metric) => [metric.value, metric.label, metric.note]),
    ...(slide.table ? [...slide.table.columns, ...slide.table.rows.flat()] : []),
    ...(slide.chart ? slide.chart.categories : []),
    ...(slide.flow ? slide.flow.steps.flatMap((step) => [step.title, step.text]) : []),
    ...(slide.timeline ? slide.timeline.flatMap((item) => [item.label, item.title, item.text]) : []),
  ];
  return chunks.filter(Boolean).join('\n');
}

function fittedTitleSize(text: string, base: number): number {
  const units = textUnits(text);
  if (units > 70) return base * 0.55;
  if (units > 58) return base * 0.62;
  if (units > 46) return base * 0.7;
  if (units > 36) return base * 0.8;
  if (units > 26) return base * 0.9;
  return base;
}

export function measureSlide(slide: DeckSlide): { titleHeight: number; bodyHeight: number; charts: number } {
  const titleBase = slide.layout === 'cover' ? 72 : slide.layout === 'section' ? 58 : 48;
  const titleSize = fittedTitleSize(slide.title, titleBase);
  const titleWidth = 1010;
  const titleHeight = estimateTextHeight(slide.title, titleWidth, titleSize, 1.15);
  const bodyText = [
    ...slide.body,
    ...slide.points.map((point) => `${point.title ?? ''} ${point.text}`),
    ...slide.columns.flatMap((column) => column.body),
  ].join('\n');
  const bodyHeight = estimateTextHeight(bodyText, 1020, 22, 1.45);
  return { titleHeight, bodyHeight, charts: (slide.chart ? 1 : 0) + (slide.table ? 1 : 0) };
}

export function validateSlides(
  slides: DeckSlide[],
  sourceText: string,
  options: { hasSources: boolean; assets: ProjectAsset[] },
): ValidationIssue[] {
  const warnings: ValidationIssue[] = [];
  const imageAssets = new Map(options.assets.filter((asset) => asset.kind === 'image').map((asset) => [asset.id, asset]));

  for (const slide of slides) {
    if (!slide.title.trim()) {
      warnings.push(issue('missing_content', 'error', '这一页缺少标题。', slide.id, 'title'));
    }
    if (slide.title.length > 46) {
      warnings.push(
        issue(
          'text_overflow',
          'warning',
          `标题较长（${slide.title.length} 字符），导出时可能换行到第二行。建议压缩到 40 字符以内。`,
          slide.id,
          'title',
        ),
      );
    }
    const measure = measureSlide(slide);
    if (measure.titleHeight > 180) {
      warnings.push(
        issue('text_overflow', 'error', '标题预计超过标题区域，请缩短标题。', slide.id, 'title'),
      );
    }
    if (measure.bodyHeight > 330) {
      warnings.push(
        issue(
          'text_overflow',
          'warning',
          '正文信息量较大，预计会挤压页脚或超出内容区。请精简文字或切换为双栏/表格版式。',
          slide.id,
          'body',
        ),
      );
    }
    if (slide.body.length > 5 || slide.points.length > 5) {
      warnings.push(
        issue('density', 'warning', '单页要点超过 5 条，观众很难在一页内记住。建议拆成两页。', slide.id, 'points'),
      );
    }
    if (slide.table) {
      if (slide.table.rows.length > 8) {
        warnings.push(
          issue('table_size', 'warning', `表格有 ${slide.table.rows.length} 行，导出后可读性可能下降。`, slide.id, 'table'),
        );
      }
      if (slide.table.columns.length > 5) {
        warnings.push(
          issue('table_size', 'warning', '表格列数超过 5 列，手机上难以阅读。', slide.id, 'table'),
        );
      }
    }
    if (slide.chart) {
      const lengths = slide.chart.series.map((series) => series.values.length);
      if (slide.chart.categories.length > 10) {
        warnings.push(
          issue('chart_data', 'warning', '图表分类超过 10 组，建议合并或改为表格。', slide.id, 'chart'),
        );
      }
      if (lengths.some((length) => length !== slide.chart!.categories.length)) {
        warnings.push(
          issue('chart_data', 'error', '图表的数据系列与分类数量不一致，导出可能失败。', slide.id, 'chart'),
        );
      }
    }
    if (slide.image?.assetId) {
      const asset = imageAssets.get(slide.image.assetId);
      if (!asset) {
        warnings.push(
          issue('missing_content', 'error', '这一页引用的图片素材已被删除或不属于当前项目。请重新选择图片或切换版式。', slide.id, 'image'),
        );
      } else if (asset.width && asset.height) {
        const ratio = asset.width / asset.height;
        if (slide.image.fit === 'contain' && (ratio > 2.6 || ratio < 0.5)) {
          warnings.push(
            issue(
              'image_distortion',
              'info',
              '这张图片的宽高比与图片区域差异较大，将等比留白显示，不会被拉伸。',
              slide.id,
              'image',
            ),
          );
        }
      }
    }
    if (
      options.hasSources &&
      (slide.table || slide.chart || slide.metrics.length > 0) &&
      slide.sourceRefs.length === 0
    ) {
      warnings.push(
        issue('missing_source', 'warning', '这一页包含数据，但没有标注资料出处。', slide.id, 'sourceRefs'),
      );
    }
  }

  if (options.hasSources && sourceText.trim()) {
    const verified = new Set(extractNumericTokens(sourceText));
    for (const slide of slides) {
      const numbers = extractNumericTokens(slideText(slide)).filter((token) => isSubstantive(token));
      const unverified = [...new Set(numbers.filter((token) => !verified.has(token)))];
      if (unverified.length > 0) {
        warnings.push(
          issue(
            'unverified_number',
            'warning',
            `以下数字未在参考资料中逐字找到，请核对后再对外使用：${unverified.slice(0, 8).join('、')}${unverified.length > 8 ? '…' : ''}`,
            slide.id,
            'numbers',
          ),
        );
      }
    }
  }

  return warnings;
}

export function extractNumericTokens(text: string): string[] {
  const matches =
    text.match(/[+-]?\d[\d,]*(?:\.\d+)?\s*(?:%|％|亿元|万元|亿|万|千|年|月|日|个|台|套|家|人|MW|kW|kWh|MWh|V|A|Ah|mm|cm|km|kg|吨|元|美元|USD|CNY|RMB)?/g) ?? [];
  return matches
    .map((token) =>
      token
        .replace(/[,，\s]/g, '')
        .replace(/％/g, '%')
        .replace(/亿元/g, '亿')
        .toLowerCase(),
    )
    .filter(Boolean);
}

function isSubstantive(token: string): boolean {
  if (/^(19|20)\d{2}年?$/.test(token)) return false; // years are usually narrative context, not claims
  if (/^\d{1,2}$/.test(token)) return false; // slide numbers and small counts
  if (/^\d{4,}$/.test(token)) return true;
  return /[.%]/.test(token) || /[a-z\u4e00-\u9fff]/.test(token);
}

export function unverifiedNumbers(deckText: string, sourceText: string): string[] {
  const verified = new Set(extractNumericTokens(sourceText));
  return [...new Set(extractNumericTokens(deckText).filter(isSubstantive))].filter(
    (token) => !verified.has(token),
  );
}
