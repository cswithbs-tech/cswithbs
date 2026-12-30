import { MetadataRoute } from 'next';

const BASE_URL = 'https://www.cswithbs.com'; // Production URL

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: [
          '/admin/',
          '/api/',
          '/writers-hub/',
          '/login',
          '/signup',
          '/profile',
          '/pricing',
        ],
      },
      {
        userAgent: [
          'meta-webindexer',
          'meta-externalagent',
          'meta-externalfetcher',
          'Bytespider',
          'GPTBot',
          'ClaudeBot',
        ],
        disallow: '/',
      },
    ],
    sitemap: `${BASE_URL}/sitemap.xml`,
  };
}
