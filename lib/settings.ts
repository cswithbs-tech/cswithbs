import { cache } from 'react';
import { unstable_cache } from 'next/cache';
import dbConnect from '@/lib/db';
import Setting from '@/models/Setting';

const fetchAllSettings = unstable_cache(
  async (): Promise<Record<string, unknown>> => {
    await dbConnect();
    const settings = await Setting.find({}).select('key value').lean();
    const map: Record<string, unknown> = {};
    for (const item of settings) {
      if (item.key) {
        map[item.key] = item.value;
      }
    }
    return map;
  },
  ['site-settings-map'],
  { revalidate: 3600, tags: ['site-settings'] }
);

/**
 * Returns a deduplicated, cached map of all global site settings.
 * Deduplicated per-request via React cache() and across requests via unstable_cache (1h TTL + tag invalidation).
 */
export const getSiteSettings = cache(async (): Promise<Record<string, unknown>> => {
  if (process.env.SKIP_DB_STATIC_PARAMS === 'true') {
    return {};
  }
  try {
    return await fetchAllSettings();
  } catch (error) {
    console.error('Failed to fetch site settings:', error);
    return {};
  }
});
