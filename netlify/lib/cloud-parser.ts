import path from 'node:path';
import ExcelJS from 'exceljs';
import mammoth from 'mammoth';
import { extractText } from 'unpdf';
import { imageSize } from 'image-size';
import type { ProjectAsset } from '../../shared/types.js';
import { ApiError } from '../../server/http.js';

export interface ParsedReference {
  name: string;
  kind: ProjectAsset['kind'];
  mime: string;
  size: number;
  extension: string;
  buffer: Buffer;
  width?: number;
  height?: number;
  pageCount?: number;
  excerpt: string;
  charCount: number;
  ocrUsed: boolean;
}

const TEXT_LIMIT = 220_000;

function cleanText(input: string): string {
  return input
    .replace(/\u0000/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function truncateText(text: string, limit = TEXT_LIMIT): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n\n[内容已截断：原始文本共 ${text.length.toLocaleString('en-US')} 字符]`;
}

function displayName(original: string): string {
  let name = path.basename(original).replace(/[\u0000-\u001f]/g, '').trim();
  if (/[\u0080-\u00ff]/.test(name) && !/[\u4e00-\u9fff]/.test(name)) {
    const decoded = Buffer.from(name, 'latin1').toString('utf8');
    if (!decoded.includes('\uFFFD') && /[\u4e00-\u9fff]/.test(decoded)) name = decoded;
  }
  return (name || '未命名资料').slice(0, 160);
}

function extensionOf(name: string): string {
  return path.extname(name).toLowerCase();
}

function kindFromName(name: string, mime: string): ProjectAsset['kind'] {
  const ext = extensionOf(name);
  if (ext === '.pdf' || mime === 'application/pdf') return 'pdf';
  if (ext === '.docx' || mime.includes('wordprocessingml')) return 'docx';
  if (ext === '.xlsx' || mime.includes('spreadsheetml')) return 'xlsx';
  if (ext === '.csv' || mime === 'text/csv') return 'csv';
  if (ext === '.txt' || ext === '.md' || mime.startsWith('text/')) return 'txt';
  if (/\.(png|jpe?g|webp|gif|bmp|tiff?)$/.test(ext) || mime.startsWith('image/')) return 'image';
  throw new ApiError(
    415,
    'unsupported_file',
    '暂不支持这个文件格式。请上传 PDF、Word (.docx)、Excel (.xlsx/.csv)、TXT/Markdown 或图片。',
  );
}

async function parsePdf(buffer: Buffer): Promise<{ text: string; pages: number }> {
  try {
    const result = await extractText(new Uint8Array(buffer), { mergePages: false });
    const pages = Array.isArray(result.text) ? result.text : [String(result.text ?? '')];
    const text = pages
      .map((page, index) => `--- 第 ${index + 1} 页 ---\n${String(page).trim()}`)
      .join('\n\n');
    return { text, pages: result.totalPages ?? pages.length };
  } catch (error) {
    throw new ApiError(
      422,
      'pdf_parse_failed',
      `PDF 文本提取失败：${error instanceof Error ? error.message : '文件可能已损坏。'}`,
    );
  }
}

async function parseDocx(buffer: Buffer): Promise<string> {
  try {
    const result = await mammoth.extractRawText({ buffer });
    return result.value;
  } catch (error) {
    throw new ApiError(
      422,
      'docx_parse_failed',
      `Word 文档解析失败：${error instanceof Error ? error.message : '请检查文件是否完整。'}`,
    );
  }
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    const item = value as Record<string, unknown>;
    if ('formula' in item) {
      const result = item.result;
      return result === undefined || result === null ? '' : cellText(result);
    }
    if ('richText' in item && Array.isArray(item.richText)) {
      return (item.richText as { text?: string }[]).map((part) => part.text ?? '').join('');
    }
    if ('text' in item) return String(item.text ?? '');
    if ('error' in item) return String(item.error ?? '');
  }
  return String(value);
}

async function parseXlsx(buffer: Buffer): Promise<string> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  } catch (error) {
    throw new ApiError(
      422,
      'xlsx_parse_failed',
      `Excel 文件解析失败：${error instanceof Error ? error.message : '请检查文件是否完整。'}`,
    );
  }
  const sections: string[] = [];
  for (const sheet of workbook.worksheets) {
    const rows: string[] = [];
    let lastRow = 0;
    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      lastRow = rowNumber;
      if (rowNumber > 600) return;
      const cells: string[] = [];
      const maxColumn = Math.min(sheet.columnCount || 0, 40);
      for (let column = 1; column <= maxColumn; column += 1) {
        cells.push(cellText(row.getCell(column).value).replace(/\t/g, ' ').replace(/\n/g, ' '));
      }
      while (cells.length > 0 && cells[cells.length - 1] === '') cells.pop();
      if (cells.some((cell) => cell !== '')) rows.push(cells.join('\t'));
    });
    const truncated = lastRow > 600 ? `\n[此工作表仅提取前 600 行，共 ${lastRow} 行]` : '';
    sections.push(
      `### 工作表：${sheet.name}\n行数：${lastRow}｜列数：${sheet.columnCount}\n\n${rows.join('\n')}${truncated}`,
    );
  }
  return sections.join('\n\n');
}

export async function parseReference(file: {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}): Promise<ParsedReference> {
  const name = displayName(file.originalname);
  const extension = extensionOf(name);
  const kind = kindFromName(name, file.mimetype || '');
  let excerpt = '';
  let width: number | undefined;
  let height: number | undefined;
  let pageCount: number | undefined;
  let ocrUsed = false;

  if (kind === 'pdf') {
    if (file.buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new ApiError(422, 'invalid_pdf', '这个文件不是有效的 PDF。');
    }
    const parsed = await parsePdf(file.buffer);
    excerpt = parsed.text;
    pageCount = parsed.pages;
    if (cleanText(excerpt).length < 20) {
      excerpt =
        '（未从 PDF 中提取到可读文本，文件可能是扫描件或纯图片 PDF。Netlify 版本不启用逐页 OCR，请补充文字版资料。）\n' +
        excerpt;
    }
  } else if (kind === 'docx') {
    if (extension === '.doc') {
      throw new ApiError(415, 'legacy_doc', '旧版 .doc 暂不支持，请另存为 .docx 后重新上传。');
    }
    excerpt = await parseDocx(file.buffer);
  } else if (kind === 'xlsx') {
    excerpt = await parseXlsx(file.buffer);
  } else if (kind === 'csv' || kind === 'txt') {
    excerpt = file.buffer.toString('utf8');
    if (excerpt.includes('\uFFFD')) excerpt = new TextDecoder('gb18030').decode(file.buffer);
  } else {
    try {
      const dimensions = imageSize(new Uint8Array(file.buffer));
      width = dimensions.width;
      height = dimensions.height;
    } catch {
      throw new ApiError(422, 'invalid_image', '无法读取这张图片的尺寸，文件可能已损坏。');
    }
    excerpt = '[图片已作为视觉素材上传。Netlify 版本不启用图片 OCR；AI 将依据文件名与您在需求中的说明使用这张图片。]';
    ocrUsed = false;
  }

  excerpt = truncateText(cleanText(excerpt));
  return {
    name,
    kind,
    mime: file.mimetype || 'application/octet-stream',
    size: file.size,
    extension,
    buffer: file.buffer,
    width,
    height,
    pageCount,
    excerpt,
    charCount: excerpt.length,
    ocrUsed,
  };
}

export function extensionForKind(kind: ProjectAsset['kind']): string {
  switch (kind) {
    case 'pdf':
      return '.pdf';
    case 'docx':
      return '.docx';
    case 'xlsx':
      return '.xlsx';
    case 'csv':
      return '.csv';
    case 'image':
      return '.img';
    default:
      return '.txt';
  }
}
