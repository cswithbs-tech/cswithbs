import { Feed } from 'feed';
import dbConnect from '@/lib/db';
import Post from '@/models/Post';
import Category from '@/models/Category';
import User from '@/models/User';
import { buildPublicFeedFilter } from '@/lib/publication';
import { escapeHtml, isSafeUrl, sanitizeHtmlContent } from '@/lib/security';

export const revalidate = 3600;

const SITE_URL = 'https://www.cswithbs.com';
const XML_CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function sanitizeXmlText(input: unknown): string {
  return String(input ?? '').replace(XML_CONTROL_CHARS, '');
}

function sanitizeCdata(input: unknown): string {
  return sanitizeXmlText(input).replace(/\]\]>/g, ']]]]><![CDATA[>');
}

function extractTipTapText(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const n = node as { type?: string; text?: string; content?: unknown[] };
  if (n.type === 'text' && typeof n.text === 'string') return n.text;
  if (n.type === 'hardBreak') return '\n';
  if (!Array.isArray(n.content)) return '';
  const joined = n.content.map(extractTipTapText).join('');
  const blockTypes = new Set(['paragraph', 'heading', 'codeBlock']);
  return n.type && blockTypes.has(n.type) ? `${joined}\n\n` : joined;
}

function buildSafeFeedContent(rawContent: unknown, fallbackExcerpt: string): string {
  const str = typeof rawContent === 'string' ? rawContent.trim() : '';
  if (str.startsWith('{')) {
    try {
      const parsed = JSON.parse(str) as { type?: string; content?: unknown[] };
      if (parsed && parsed.type === 'doc' && Array.isArray(parsed.content)) {
        const text = extractTipTapText(parsed).trim();
        if (text) {
          return sanitizeCdata(
            text
              .split(/\n{2,}/)
              .map((p) => `<p>${escapeHtml(p)}</p>`)
              .join(''),
          );
        }
        return sanitizeCdata(escapeHtml(fallbackExcerpt));
      }
    } catch {
      // Not valid JSON; treat as HTML below.
    }
  }
  const sanitized = sanitizeHtmlContent(str);
  return sanitizeCdata(sanitized || escapeHtml(fallbackExcerpt));
}

function resolveSafeImageUrl(rawImage: unknown): string | undefined {
  if (!isSafeUrl(rawImage)) return undefined;
  const trimmed = (rawImage as string).trim();
  const candidate = trimmed.startsWith('/') ? `${SITE_URL}${trimmed}` : trimmed;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return undefined;
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function createBaseFeed(updated: Date): Feed {
  return new Feed({
    title: 'CSWITHBS',
    description: 'Academic Portfolio & Study Materials',
    id: `${SITE_URL}/`,
    link: `${SITE_URL}/`,
    language: 'en',
    image: `${SITE_URL}/icon.png`,
    favicon: `${SITE_URL}/favicon.ico`,
    copyright: `All rights reserved ${new Date().getFullYear()}, CSWITHBS`,
    updated,
    generator: 'Feed for Node.js',
    feedLinks: {
      atom: `${SITE_URL}/feed.xml`,
    },
    author: {
      name: 'CSWITHBS Team',
      link: `${SITE_URL}/about`,
    },
  });
}

function xmlResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
    },
  });
}

export async function GET() {
  if (process.env.SKIP_DB_STATIC_PARAMS === 'true') {
    return xmlResponse(createBaseFeed(new Date()).rss2());
  }

  await dbConnect();

  const posts = await Post.find(buildPublicFeedFilter())
    .sort({ createdAt: -1 })
    .limit(20)
    .select('title slug excerpt content createdAt image author category')
    .populate({ path: 'author', model: User, select: 'name' })
    .populate({ path: 'category', model: Category, select: 'name' })
    .lean();

  const feed = createBaseFeed(
    posts[0]?.createdAt ? new Date(posts[0].createdAt) : new Date(),
  );

  posts.forEach((rawPost) => {
    const post = rawPost as {
      title?: string;
      slug?: string;
      excerpt?: string;
      content?: string;
      createdAt: Date | string;
      image?: string;
      author?: { name?: string };
      category?: { name?: string };
    };
    const safeSlug = encodeURIComponent(String(post.slug || ''));
    const postUrl = `${SITE_URL}/blog/${safeSlug}`;
    const safeExcerpt = String(post.excerpt || '');
    const safeImage = resolveSafeImageUrl(post.image);

    feed.addItem({
      title: sanitizeCdata(post.title || ''),
      id: postUrl,
      link: postUrl,
      description: sanitizeCdata(safeExcerpt),
      content: buildSafeFeedContent(post.content, safeExcerpt),
      author: [
        {
          name: sanitizeXmlText(post.author?.name || 'CSWITHBS Team'),
        },
      ],
      date: new Date(post.createdAt),
      ...(safeImage ? { image: safeImage } : {}),
      category: [{ name: sanitizeXmlText(post.category?.name || 'Uncategorized') }],
    });
  });

  return xmlResponse(feed.rss2());
}
