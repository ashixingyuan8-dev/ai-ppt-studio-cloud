import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import mammoth from 'mammoth';
import sharp from 'sharp';
import { extractText } from 'unpdf';
import { config } from './config.js';
import type { ProjectAsset } from '../shared/types.js';
import { ApiError } from './http.js';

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
  // Busboy historically decodes multipart filenames as latin1. Browsers send
  // UTF-8 bytes, so recover Chinese/Japanese/Korean names when they look like
  // mojibake. If decoding fails, keep the original name untouched.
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
    const messages = result.messages.filter((message) => message.type === 'error');
    const note = messages.length
      ? `\n\n[解析提示] ${messages.map((message) => message.message).join('；')}`
      : '';
    return `${result.value}${note}`;
  } catch (error) {
    throw new ApiError(
      422,
      'docx_parse_failed',
      `Word 文档解析失败：${error instanceof Error ? error.message : '请检查文件是否完整。'}`,
    );
  }
}

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    if ('formula' in value) {
      const result = (value as ExcelJS.CellFormulaValue).result;
      return result === undefined || result === null ? '' : cellText(result as ExcelJS.CellValue);
    }
    if ('richText' in value) {
      return (value as ExcelJS.CellRichTextValue).richText.map((part) => part.text).join('');
    }
    if ('text' in value) return String((value as ExcelJS.CellHyperlinkValue).text ?? '');
    if ('error' in value) return String((value as ExcelJS.CellErrorValue).error ?? '');
    return String(value);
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

async function parseImage(buffer: Buffer): Promise<{ width: number; height: number; text: string }> {
  const metadata = await sharp(buffer).metadata();
  if (!metadata.width || !metadata.height) {
    throw new ApiError(422, 'invalid_image', '无法读取这张图片的尺寸，文件可能已损坏。');
  }
  let text = '';
  if (config.ocrEnabled) {
    try {
      text = await ocrImage(buffer);
    } catch (error) {
      console.warn('[ocr] image OCR unavailable:', error instanceof Error ? error.message : error);
    }
  }
  return { width: metadata.width, height: metadata.height, text };
}

let ocrQueue: Promise<unknown> = Promise.resolve();

export async function ocrImage(buffer: Buffer): Promise<string> {
  // OCR is intentionally serialized: one worker at a time keeps memory bounded.
  const run = ocrQueue.then(async () => {
    const langDir = await ensureOcrLanguageFiles();
    const { createWorker } = await import('tesseract.js');
    const processed = await sharp(buffer)
      .rotate()
      .resize({ width: 2200, height: 2200, fit: 'inside', withoutEnlargement: true })
      .grayscale()
      .normalize()
      .png()
      .toBuffer();
    const worker = await createWorker(['chi_sim', 'eng'], 1, {
      langPath: langDir,
      cachePath: path.join(config.dataDir, 'ocr-cache'),
      gzip: true,
      logger: () => undefined,
    });
    try {
      const result = await worker.recognize(processed);
      return result.data.text.trim();
    } finally {
      await worker.terminate();
    }
  });
  ocrQueue = run.catch(() => undefined);
  return (await run) as string;
}

let ocrLangDirPromise: Promise<string> | null = null;

async function ensureOcrLanguageFiles(): Promise<string> {
  if (!ocrLangDirPromise) {
    ocrLangDirPromise = (async () => {
      const destination = path.join(config.dataDir, 'ocr-lang');
      await fs.mkdir(destination, { recursive: true });
      const packages = ['@tesseract.js-data/chi_sim', '@tesseract.js-data/eng'];
      for (const pkg of packages) {
        const packageRoot = path.join(config.projectRoot, 'node_modules', ...pkg.split('/'));
        let entries: string[] = [];
        try {
          entries = await fs.readdir(packageRoot, { recursive: true });
        } catch {
          continue;
        }
        const candidate = entries.find((entry) => entry.endsWith('.traineddata.gz'));
        if (candidate) {
          await fs.copyFile(
            path.join(packageRoot, candidate),
            path.join(destination, path.basename(candidate)),
          );
        }
      }
      return destination;
    })();
  }
  return ocrLangDirPromise;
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
        '（未从 PDF 中提取到可读文本，文件可能是扫描件或纯图片 PDF。请补充文字版资料，或在需求中说明图片内容。）\n' +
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
    if (excerpt.includes('\uFFFD')) {
      excerpt = new TextDecoder('gb18030').decode(file.buffer);
    }
  } else {
    const image = await parseImage(file.buffer);
    width = image.width;
    height = image.height;
    excerpt = image.text
      ? `[图片 OCR 识别文字]\n${image.text}`
      : '[图片已作为视觉素材上传。未识别到文字，AI 将依据文件名与您在需求中的说明使用这张图片。]';
    ocrUsed = Boolean(image.text);
  }

  excerpt = truncateText(cleanText(excerpt));
  const charCount = excerpt.length;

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
    charCount,
    ocrUsed,
  };
}

export async function storeParsedReference(
  parsed: ParsedReference,
  userId: string,
  assetId: string,
): Promise<{ filePath: string; thumbPath: string | null }> {
  const userDir = path.join(config.uploadDir, userId);
  const thumbDir = path.join(userDir, 'thumbs');
  await fs.mkdir(userDir, { recursive: true });
  await fs.mkdir(thumbDir, { recursive: true });
  const ext = parsed.extension || extensionForKind(parsed.kind);
  const filePath = path.join(userDir, `${assetId}${ext}`);
  await fs.writeFile(filePath, parsed.buffer);

  let thumbPath: string | null = null;
  if (parsed.kind === 'image') {
    thumbPath = path.join(thumbDir, `${assetId}.webp`);
    try {
      await sharp(parsed.buffer)
        .rotate()
        .resize({ width: 720, height: 480, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82 })
        .toFile(thumbPath);
    } catch {
      thumbPath = null;
    }
  }
  return { filePath, thumbPath };
}

function extensionForKind(kind: ProjectAsset['kind']): string {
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

export function newAssetId(): string {
  return `ast_${randomUUID()}`;
}
