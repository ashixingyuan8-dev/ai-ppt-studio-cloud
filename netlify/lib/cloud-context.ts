import type { Context } from '@netlify/functions';

let current: Pick<Context, 'waitUntil'> | null = null;

export function setRuntimeContext(context: Pick<Context, 'waitUntil'> | null): void {
  current = context;
}

export function getWaitUntil(): ((promise: Promise<unknown>) => void) | undefined {
  return current?.waitUntil;
}
