import { config } from './config.js';
import { ApiError } from './http.js';
import {
  normalizeGeneratedSlide,
  normalizeOutline,
  placeholderSlide,
} from './slides.js';
import type { DeckOutline, DeckSlide } from '../shared/types.js';
import type { GenerationContext } from './prompts.js';
import {
  deckBatchPrompt,
  deckSystemPrompt,
  outlineSystemPrompt,
  outlineUserPrompt,
  regenerateSlidePrompt,
  repairJsonPrompt,
} from './prompts.js';

interface JsonCallOptions {
  system: string;
  user: string;
  maxTokens: number;
  temperature: number;
  label: string;
}

let lastTokenUsage: { prompt: number; completion: number; total: number } | null = null;

export function getLastTokenUsage(): typeof lastTokenUsage {
  return lastTokenUsage;
}

function stripJsonFence(content: string): string {
  let text = content.trim();
  if (text.startsWith('```')) {
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  }
  const firstObject = text.indexOf('{');
  const firstArray = text.indexOf('[');
  const start =
    firstObject === -1 ? firstArray : firstArray === -1 ? firstObject : Math.min(firstObject, firstArray);
  if (start > 0) text = text.slice(start);
  const end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
  if (end >= 0 && end < text.length - 1) text = text.slice(0, end + 1);
  return text;
}

async function callDeepSeekJson(options: JsonCallOptions): Promise<unknown> {
  if (!config.aiConfigured) {
    throw new ApiError(
      503,
      'ai_not_configured',
      '服务端尚未配置 DEEPSEEK_API_KEY，AI 生成暂不可用。请在服务端环境变量中配置密钥。',
    );
  }

  const endpoint = `${config.deepseekBaseUrl}/chat/completions`;
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.aiTimeoutMs);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.deepseekApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: config.deepseekModel,
          messages: [
            { role: 'system', content: options.system },
            { role: 'user', content: options.user },
          ],
          temperature: options.temperature,
          max_tokens: options.maxTokens,
          response_format: { type: 'json_object' },
          stream: false,
        }),
        signal: controller.signal,
      });
      const raw = await response.text();
      if (!response.ok) {
        let message = `DeepSeek API 返回 ${response.status}`;
        try {
          const parsed = JSON.parse(raw) as { error?: { message?: string } };
          if (parsed.error?.message) message = parsed.error.message;
        } catch {
          // Keep the HTTP status message.
        }
        if (response.status === 401) {
          throw new ApiError(503, 'ai_auth_failed', 'DeepSeek API 密钥无效，请联系管理员更新服务端配置。');
        }
        if (response.status === 402) {
          throw new ApiError(503, 'ai_balance', 'DeepSeek 账户余额不足，暂时无法生成。');
        }
        if (response.status === 429 || response.status >= 500) {
          lastError = new ApiError(503, 'ai_unavailable', `AI 服务暂时不可用：${message}`);
          await new Promise((resolve) => setTimeout(resolve, 1200 * attempt));
          continue;
        }
        throw new ApiError(502, 'ai_error', `AI 生成失败：${message}`);
      }

      const data = JSON.parse(raw) as {
        choices?: { message?: { content?: string }; finish_reason?: string }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      };
      lastTokenUsage = {
        prompt: data.usage?.prompt_tokens ?? 0,
        completion: data.usage?.completion_tokens ?? 0,
        total: data.usage?.total_tokens ?? 0,
      };
      const content = data.choices?.[0]?.message?.content?.trim() ?? '';
      if (!content) {
        lastError = new ApiError(502, 'ai_empty', 'AI 返回了空内容，正在重试。');
        await new Promise((resolve) => setTimeout(resolve, 800));
        continue;
      }
      if (data.choices?.[0]?.finish_reason === 'length') {
        lastError = new ApiError(502, 'ai_truncated', 'AI 输出被截断，内容过长。请减少页数或拆分生成。');
        continue;
      }
      try {
        return JSON.parse(stripJsonFence(content)) as unknown;
      } catch {
        lastError = new ApiError(502, 'ai_invalid_json', 'AI 返回的内容不是有效 JSON，正在重试。');
        console.warn(`[ai] invalid JSON from ${options.label}, attempt ${attempt}`);
        await new Promise((resolve) => setTimeout(resolve, 700));
        continue;
      }
    } catch (error) {
      if (error instanceof ApiError) {
        lastError = error;
        if (error.code === 'ai_auth_failed' || error.code === 'ai_balance' || error.code === 'ai_error') {
          throw error;
        }
      } else if (error instanceof Error && error.name === 'AbortError') {
        lastError = new ApiError(504, 'ai_timeout', 'AI 生成超时，请重试。');
      } else {
        lastError = error;
      }
      if (attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
      }
    } finally {
      clearTimeout(timer);
    }
  }

  if (lastError instanceof ApiError) throw lastError;
  throw new ApiError(
    502,
    'ai_failed',
    `AI 生成失败：${lastError instanceof Error ? lastError.message : '未知错误'}`,
  );
}

function chunk<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}

export async function generateOutline(context: GenerationContext): Promise<DeckOutline> {
  const system = outlineSystemPrompt(context);
  const user = outlineUserPrompt(context);
  let parsed = await callDeepSeekJson({
    system,
    user,
    maxTokens: 4096,
    temperature: 0.5,
    label: 'outline',
  });
  let outline = normalizeOutline(parsed, context.config);

  if (outline.slides.length !== context.config.slideCount) {
    const correction = [
      user,
      '',
      '## 结构修正',
      `上一次输出为 ${outline.slides.length} 页，但要求正好 ${context.config.slideCount} 页。`,
      '请重新输出完整 JSON，页数必须精确匹配；不要只输出修改部分。',
      JSON.stringify(parsed).slice(0, 12000),
    ].join('\n');
    parsed = await callDeepSeekJson({
      system,
      user: correction,
      maxTokens: 4096,
      temperature: 0.35,
      label: 'outline-repair',
    });
    outline = normalizeOutline(parsed, context.config);
  }

  if (outline.slides.length !== context.config.slideCount) {
    throw new ApiError(
      502,
      'outline_count_mismatch',
      `AI 返回了 ${outline.slides.length} 页大纲，与要求的 ${context.config.slideCount} 页不一致。请重试，或调整页数。`,
    );
  }
  if (!outline.slides.some((slide) => slide.layoutHint === 'cover')) {
    outline.slides[0].layoutHint = 'cover';
  }
  if (!outline.slides.some((slide) => slide.layoutHint === 'closing')) {
    outline.slides[outline.slides.length - 1].layoutHint = 'closing';
  }
  return outline;
}

export interface DeckBatchCallback {
  (slides: DeckSlide[], completed: number, total: number, message: string): void | Promise<void>;
}

export async function generateDeck(
  context: GenerationContext,
  outline: DeckOutline,
  onBatch: DeckBatchCallback,
): Promise<{ slides: DeckSlide[]; warnings: string[] }> {
  const batches = chunk(outline.slides, 4);
  const allSlides: DeckSlide[] = [];
  const qualityWarnings: string[] = [];
  let completed = 0;

  for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
    const batch = batches[batchIndex];
    const prompt = deckBatchPrompt({
      context,
      outline,
      batch,
      batchIndex,
      totalBatches: batches.length,
    });
    let parsed = await callDeepSeekJson({
      system: deckSystemPrompt(context),
      user: prompt,
      maxTokens: 8192,
      temperature: 0.45,
      label: `slides-${batchIndex + 1}`,
    });
    let rawSlides = extractSlides(parsed);

    if (rawSlides.length !== batch.length) {
      qualityWarnings.push(
        `第 ${batchIndex + 1} 批 AI 返回 ${rawSlides.length} 页，预期 ${batch.length} 页；已自动补齐/保留可用页面。`,
      );
      const correction = [
        prompt,
        '',
        '## 结构修正',
        `上一次只返回了 ${rawSlides.length} 页，必须正好 ${batch.length} 页。`,
        '请重新输出完整 {"slides":[...]}，顺序和 layoutHint 与大纲一致。',
      ].join('\n');
      try {
        parsed = await callDeepSeekJson({
          system: deckSystemPrompt(context),
          user: correction,
          maxTokens: 8192,
          temperature: 0.3,
          label: `slides-${batchIndex + 1}-repair`,
        });
        const repaired = extractSlides(parsed);
        if (repaired.length >= rawSlides.length) rawSlides = repaired;
      } catch (error) {
        console.warn('[ai] batch repair failed:', error);
      }
    }

    const batchSlides: DeckSlide[] = [];
    for (let index = 0; index < batch.length; index += 1) {
      const outlineSlide = batch[index];
      const raw = rawSlides[index];
      if (!raw) {
        qualityWarnings.push(`“${outlineSlide.title}”未生成，已用大纲要点创建待编辑页面。`);
        batchSlides.push(placeholderSlide(outlineSlide, completed + index, context.assets));
      } else {
        batchSlides.push(
          normalizeGeneratedSlide(raw, outlineSlide, context.assets),
        );
      }
    }
    allSlides.push(...batchSlides);
    completed += batchSlides.length;
    await onBatch(allSlides, completed, outline.slides.length, `已生成 ${completed}/${outline.slides.length} 页`);
  }

  return { slides: allSlides, warnings: qualityWarnings };
}

function extractSlides(parsed: unknown): Record<string, unknown>[] {
  if (Array.isArray(parsed)) return parsed as Record<string, unknown>[];
  if (parsed && typeof parsed === 'object') {
    const record = parsed as Record<string, unknown>;
    if (Array.isArray(record.slides)) return record.slides as Record<string, unknown>[];
    if (record.slide && typeof record.slide === 'object') {
      return [record.slide as Record<string, unknown>];
    }
    if (record.title || record.layout) return [record];
  }
  return [];
}

export async function regenerateSlide(input: {
  context: GenerationContext;
  outline: DeckOutline | null;
  slide: DeckSlide;
  instruction: string;
}): Promise<DeckSlide> {
  const prompt = regenerateSlidePrompt({
    context: input.context,
    outline: input.outline,
    slide: input.slide,
    instruction: input.instruction,
    assets: input.context.assets,
  });
  const parsed = await callDeepSeekJson({
    system: deckSystemPrompt(input.context),
    user: prompt,
    maxTokens: 4096,
    temperature: 0.5,
    label: 'regenerate-slide',
  });
  const raw = extractSlides(parsed)[0];
  if (!raw) {
    throw new ApiError(502, 'invalid_slide_response', 'AI 没有返回可用的页面内容，请重试。');
  }
  const fallback = {
    title: input.slide.title,
    purpose: input.slide.notes ?? '',
    layoutHint: input.slide.layout,
    keyPoints: input.slide.body,
    sourceRefs: input.slide.sourceRefs,
  };
  const next = normalizeGeneratedSlide(raw, fallback, input.context.assets, input.slide.id);
  next.id = input.slide.id;
  return next;
}

export async function repairJsonOnce(
  context: GenerationContext,
  originalPrompt: string,
  errors: string,
  maxTokens = 8192,
): Promise<unknown> {
  return callDeepSeekJson({
    system: deckSystemPrompt(context),
    user: `${originalPrompt}\n\n${repairJsonPrompt(errors)}`,
    maxTokens,
    temperature: 0.2,
    label: 'json-repair',
  });
}
