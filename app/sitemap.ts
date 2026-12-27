
import { MetadataRoute } from 'next';
import dbConnect from '@/lib/db';
import Post from '@/models/Post';
import Subject from '@/models/Subject';
import Note from '@/models/Note';
import { buildPublishedFilter, buildPublishedSubjectFilter } from '@/lib/publication';
import { getSiteSettings } from '@/lib/settings';
import { parseProPaymentConfig } from '@/lib/pro-settings';

const BASE_URL = 'https://www.cswithbs.com'; // Production URL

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
    }).sort({ updatedAt: -1 }).select('slug updatedAt').lean(),
    getSiteSettings(),
  ]);
  const proConfig = parseProPaymentConfig(siteSettings);

  const blogEntries: MetadataRoute.Sitemap = posts.map((post: any) => ({
    url: `${BASE_URL}/blog/${post.slug}`,
    lastModified: new Date(post.updatedAt),
    changeFrequency: 'weekly',
    priority: 0.8,
  }));


  // Fetch Courses (Subjects) — only published (incl. legacy missing-status), public courses
  const subjects = await Subject.find({
    ...buildPublishedSubjectFilter(),
    isRestricted: { $ne: true },
  }).select('_id slug updatedAt').lean();
  const activeSubjectIds = subjects.map((s: any) => s._id);

  const courseEntries: MetadataRoute.Sitemap = subjects.map((subject: any) => ({
    url: `${BASE_URL}/courses/${subject.slug}`,
    lastModified: new Date(subject.updatedAt || new Date()),
    changeFrequency: 'weekly',
    priority: 0.9,
  }));

  // Fetch public indexable Lessons (Notes) belonging to published Subjects
  const notes = await Note.find({
    subject: { $in: activeSubjectIds },
    noindex: { $ne: true },
    isRestricted: { $ne: true },
    $or: [
      { status: 'published' },
      { status: 'scheduled', scheduledPublishDate: { $lte: new Date() } }
    ]
  }).populate('subject', 'slug').select('slug updatedAt subject').lean();

  const lessonEntries: MetadataRoute.Sitemap = notes
    .filter((note: any) => note.subject?.slug)
    .map((note: any) => ({
      url: `${BASE_URL}/courses/${note.subject.slug}/${note.slug}`,
      lastModified: new Date(note.updatedAt || new Date()),
      changeFrequency: 'weekly',
      priority: 0.8,
    }));

  const staticPages: MetadataRoute.Sitemap = [
    {
      url: BASE_URL,
      lastModified: new Date(),
      changeFrequency: 'daily',
      priority: 1.0,
    },
    {
      url: `${BASE_URL}/about`,
      lastModified: new Date(),
      changeFrequency: 'monthly',
      priority: 0.5,
    },
    {
      url: `${BASE_URL}/blog`,
      lastModified: new Date(),
      changeFrequency: 'daily',
      priority: 0.9,
    },

    {
      url: `${BASE_URL}/contact`,
      lastModified: new Date(),
      changeFrequency: 'yearly',
      priority: 0.5,
    },
    {
      url: `${BASE_URL}/courses`,
      lastModified: new Date(),
      changeFrequency: 'weekly',
      priority: 0.9,
    },
    {
      url: `${BASE_URL}/courses/all`,
      lastModified: new Date(),
      changeFrequency: 'weekly',
      priority: 0.8,
    },
    ...(proConfig.paymentsEnabled
      ? [
          {
            url: `${BASE_URL}/pricing`,
            lastModified: new Date(),
            changeFrequency: 'weekly' as const,
            priority: 0.8,
          },
        ]
      : []),
    {
      url: `${BASE_URL}/gallery`,
      lastModified: new Date(),
      changeFrequency: 'monthly',
      priority: 0.6,
    },
    {
      url: `${BASE_URL}/research`,
      lastModified: new Date(),
      changeFrequency: 'weekly',
      priority: 0.8,
    },
    {
      url: `${BASE_URL}/research/collaborations`,
      lastModified: new Date(),
      changeFrequency: 'weekly',
      priority: 0.7,
    },
    {
      url: `${BASE_URL}/privacy`,
      lastModified: new Date(),
      changeFrequency: 'yearly',
      priority: 0.3,
    },
    {
      url: `${BASE_URL}/terms`,
      lastModified: new Date(),
      changeFrequency: 'yearly',
      priority: 0.3,
    },
    {
      url: `${BASE_URL}/cookies`,
      lastModified: new Date(),
      changeFrequency: 'yearly',
      priority: 0.3,
    }
  ];

  return [...staticPages, ...blogEntries, ...courseEntries, ...lessonEntries];
}
