import { MetadataRoute } from 'next';
import dbConnect from '@/lib/db';
import Post from '@/models/Post';
import Subject from '@/models/Subject';
import Note from '@/models/Note';
import { buildPublishedFilter, buildPublishedSubjectFilter } from '@/lib/publication';
import { getSiteSettings } from '@/lib/settings';
import { parseProPaymentConfig } from '@/lib/pro-settings';

const BASE_URL = 'https://www.cswithbs.com';

export const revalidate = 3600;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  if (process.env.SKIP_DB_STATIC_PARAMS === 'true') {
    return [];
  }
  await dbConnect();

  const publishedFilter = buildPublishedFilter();

  const [posts, siteSettings] = await Promise.all([
    Post.find({
      noindex: { $ne: true },
      $and: [
        publishedFilter,
        {
          $or: [
            { isRestricted: { $ne: true } },
            { isFreePreview: true },
          ],
        },
      ],
    })
      .sort({ updatedAt: -1 })
      .select('slug updatedAt')
      .lean(),
    getSiteSettings(),
  ]);
  const proConfig = parseProPaymentConfig(siteSettings);

  const blogEntries: MetadataRoute.Sitemap = (
    posts as Array<{ slug: string; updatedAt?: Date | string }>
  ).map((post) => ({
    url: `${BASE_URL}/blog/${post.slug}`,
    ...(post.updatedAt ? { lastModified: new Date(post.updatedAt) } : {}),
    changeFrequency: 'weekly',
    priority: 0.8,
  }));

  // Fetch Courses (Subjects) — only published, public courses
  const subjects = (await Subject.find({
    ...buildPublishedSubjectFilter(),
    isRestricted: { $ne: true },
  })
    .select('_id slug updatedAt')
    .lean()) as Array<{ _id: unknown; slug: string; updatedAt?: Date | string }>;
  const activeSubjectIds = subjects.map((s) => s._id);

  const courseEntries: MetadataRoute.Sitemap = subjects.map((subject) => ({
    url: `${BASE_URL}/courses/${subject.slug}`,
    ...(subject.updatedAt ? { lastModified: new Date(subject.updatedAt) } : {}),
    changeFrequency: 'weekly',
    priority: 0.9,
  }));

  // Fetch public indexable Lessons (Notes) belonging to published Subjects
  const notes = (await Note.find({
    subject: { $in: activeSubjectIds },
    noindex: { $ne: true },
    isRestricted: { $ne: true },
    $or: [
      { status: 'published' },
      { status: 'scheduled', scheduledPublishDate: { $lte: new Date() } },
    ],
  })
    .populate('subject', 'slug')
    .select('slug updatedAt subject')
    .lean()) as Array<{
    slug: string;
    updatedAt?: Date | string;
    subject?: { slug?: string } | null;
  }>;

  const lessonEntries: MetadataRoute.Sitemap = notes
    .filter((note) => note.subject?.slug)
    .map((note) => ({
      url: `${BASE_URL}/courses/${note.subject!.slug}/${note.slug}`,
      ...(note.updatedAt ? { lastModified: new Date(note.updatedAt) } : {}),
      changeFrequency: 'weekly',
      priority: 0.8,
    }));

  // Omit lastModified on static routes without a meaningful editorial modification date
  const staticPages: MetadataRoute.Sitemap = [
    { url: BASE_URL, changeFrequency: 'daily', priority: 1.0 },
    { url: `${BASE_URL}/about`, changeFrequency: 'monthly', priority: 0.5 },
    { url: `${BASE_URL}/blog`, changeFrequency: 'daily', priority: 0.9 },
    { url: `${BASE_URL}/contact`, changeFrequency: 'yearly', priority: 0.5 },
    { url: `${BASE_URL}/courses`, changeFrequency: 'weekly', priority: 0.9 },
    { url: `${BASE_URL}/courses/all`, changeFrequency: 'weekly', priority: 0.8 },
    // Align /pricing sitemap inclusion with robots.ts & page-level noindex using paymentsEnabled
    ...(proConfig.paymentsEnabled
      ? [
          {
            url: `${BASE_URL}/pricing`,
            changeFrequency: 'weekly' as const,
            priority: 0.8,
          },
        ]
      : []),
    { url: `${BASE_URL}/gallery`, changeFrequency: 'monthly', priority: 0.6 },
    { url: `${BASE_URL}/research`, changeFrequency: 'weekly', priority: 0.8 },
    { url: `${BASE_URL}/research/collaborations`, changeFrequency: 'weekly', priority: 0.7 },
    { url: `${BASE_URL}/privacy`, changeFrequency: 'yearly', priority: 0.3 },
    { url: `${BASE_URL}/terms`, changeFrequency: 'yearly', priority: 0.3 },
    { url: `${BASE_URL}/cookies`, changeFrequency: 'yearly', priority: 0.3 },
  ];

  return [...staticPages, ...blogEntries, ...courseEntries, ...lessonEntries];
}
