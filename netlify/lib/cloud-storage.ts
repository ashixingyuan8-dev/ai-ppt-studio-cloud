import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Persistent file storage for the Render + Supabase deployment.
 * Buckets are private; only the backend service-role key can read/write them.
 */
const ASSETS_BUCKET = 'ai-ppt-assets';
const EXPORTS_BUCKET = 'ai-ppt-exports';

let client: SupabaseClient | null = null;
let storageReady: Promise<void> | null = null;

function supabase(): SupabaseClient {
  const url = process.env.SUPABASE_URL || '';
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!url || !serviceKey) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be configured.');
  }
  if (!client) {
    client = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return client;
}

async function ensureBucket(name: string): Promise<void> {
  const storage = supabase().storage;
  const { data, error } = await storage.getBucket(name);
  if (data && !error) return;
  const created = await storage.createBucket(name, { public: false });
  if (created.error && !created.error.message.toLowerCase().includes('already exists')) {
    throw new Error(`Cannot create Supabase Storage bucket ${name}: ${created.error.message}`);
  }
}

export async function ensureStorage(): Promise<void> {
  if (!storageReady) {
    storageReady = (async () => {
      await ensureBucket(ASSETS_BUCKET);
      await ensureBucket(EXPORTS_BUCKET);
    })();
  }
  await storageReady;
}

export function assetKey(userId: string, assetId: string, extension: string): string {
  return `${userId}/${assetId}${extension || ''}`.replace(/\/+/g, '/');
}

export async function putAsset(
  key: string,
  data: Uint8Array,
  metadata: Record<string, string>,
): Promise<void> {
  await ensureStorage();
  const { error } = await supabase()
    .storage.from(ASSETS_BUCKET)
    .upload(key, Buffer.from(data), {
      contentType: metadata.mime || 'application/octet-stream',
      upsert: true,
    });
  if (error) throw new Error(`Supabase upload failed: ${error.message}`);
}

export async function getAsset(key: string): Promise<ArrayBuffer | null> {
  await ensureStorage();
  const { data, error } = await supabase().storage.from(ASSETS_BUCKET).download(key);
  if (error || !data) return null;
  return data.arrayBuffer();
}

export async function deleteAssetBlob(key: string): Promise<void> {
  await ensureStorage();
  const { error } = await supabase().storage.from(ASSETS_BUCKET).remove([key]);
  if (error) throw new Error(`Supabase delete failed: ${error.message}`);
}

export async function putExport(
  key: string,
  data: Uint8Array,
  metadata: Record<string, string>,
): Promise<void> {
  await ensureStorage();
  const { error } = await supabase()
    .storage.from(EXPORTS_BUCKET)
    .upload(key, Buffer.from(data), {
      contentType:
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      upsert: true,
    });
  if (error) throw new Error(`Supabase export upload failed: ${error.message}`);
}

export async function getExport(key: string): Promise<ArrayBuffer | null> {
  await ensureStorage();
  const { data, error } = await supabase().storage.from(EXPORTS_BUCKET).download(key);
  if (error || !data) return null;
  return data.arrayBuffer();
}
