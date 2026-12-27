import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildPublicFeedFilter } from "../lib/publication";

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

async function main() {
  // Stub DB env and cached connection BEFORE importing route.ts / lib/db.ts
  process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/unit_test_unused";
  const g = globalThis as unknown as {
    mongoose?: { conn: unknown; promise: Promise<unknown> };
  };
  g.mongoose = { conn: {}, promise: Promise.resolve({}) };

  const { default: Post } = await import("../models/Post");
  const { GET } = await import("../app/feed.xml/route");

  await test("buildPublicFeedFilter enforces published, non-noindex, and non-restricted criteria", () => {
    const now = new Date("2026-12-27T00:00:00.000Z");
    const filter = buildPublicFeedFilter(now);
    assert.deepEqual(filter.noindex, { $ne: true });
    assert.deepEqual(filter.isRestricted, { $ne: true });
    assert.deepEqual(filter.$or, [
      { status: "published" },
      { status: "scheduled", scheduledPublishDate: { $lte: now } },
    ]);
  });

  await test("GET /feed.xml returns empty valid RSS when SKIP_DB_STATIC_PARAMS=true", async () => {
    const prev = process.env.SKIP_DB_STATIC_PARAMS;
    process.env.SKIP_DB_STATIC_PARAMS = "true";
    try {
      const res = await GET();
      const xml = await res.text();
      assert.equal(res.status, 200);
      assert.match(res.headers.get("Content-Type") || "", /application\/xml/);
      assert.match(xml, /<rss version="2\.0"/);
      assert.doesNotMatch(xml, /<item>/);
    } finally {
      if (prev === undefined) delete process.env.SKIP_DB_STATIC_PARAMS;
      else process.env.SKIP_DB_STATIC_PARAMS = prev;
    }
  });

  await test("GET /feed.xml excludes restricted, noindex, and draft posts and never leaks email or raw scripts", async () => {
    const prevSkip = process.env.SKIP_DB_STATIC_PARAMS;
    delete process.env.SKIP_DB_STATIC_PARAMS;

    const now = new Date();
    const past = new Date(now.getTime() - 60_000);
    const future = new Date(now.getTime() + 60_000);

    const fixturePosts = [
      {
        title: "Algorithms & Trees 'Guide'",
        slug: "algorithms-guide",
        excerpt: "Public summary & overview",
        content: "<p>Public body</p><script>alert(1)</script>",
        status: "published",
        isRestricted: false,
        isFreePreview: false,
        noindex: false,
        createdAt: past,
        image: "https://res.cloudinary.com/demo/public.png",
        author: { name: "CSwithBS Author", email: "private-author@example.com" },
        category: { name: "DSA" },
      },
      {
        title: "Restricted PRO Article",
        slug: "restricted-pro-article",
        excerpt: "Premium excerpt",
        content: "<p>SECRET_PRO_BODY_NEVER_IN_RSS</p>",
        status: "published",
        isRestricted: true,
        isFreePreview: false,
        noindex: false,
        createdAt: past,
        author: { name: "CSwithBS Author", email: "private-author@example.com" },
        category: { name: "Systems" },
      },
      {
        title: "Restricted With Free Preview",
        slug: "restricted-free-preview",
        excerpt: "Preview excerpt",
        content: "<p>RESTRICTED_PREVIEW_BODY_EXCLUDED</p>",
        status: "published",
        isRestricted: true,
        isFreePreview: true,
        noindex: false,
        createdAt: past,
        author: { name: "CSwithBS Author", email: "private-author@example.com" },
        category: { name: "Systems" },
      },
      {
        title: "Noindex Hidden Article",
        slug: "noindex-article",
        excerpt: "Hidden",
        content: "<p>NOINDEX_BODY_EXCLUDED</p>",
        status: "published",
        isRestricted: false,
        noindex: true,
        createdAt: past,
        author: { name: "CSwithBS Author" },
        category: { name: "Misc" },
      },
      {
        title: "Draft Article",
        slug: "draft-article",
        excerpt: "Draft",
        content: "<p>DRAFT_BODY_EXCLUDED</p>",
        status: "draft",
        isRestricted: false,
        noindex: false,
        createdAt: past,
        author: { name: "CSwithBS Author" },
        category: { name: "Misc" },
      },
      {
        title: "Future Scheduled Article",
        slug: "future-article",
        excerpt: "Future",
        content: "<p>FUTURE_BODY_EXCLUDED</p>",
        status: "scheduled",
        scheduledPublishDate: future,
        isRestricted: false,
        noindex: false,
        createdAt: past,
        author: { name: "CSwithBS Author" },
        category: { name: "Misc" },
      },
    ];

    let capturedQuery: Record<string, unknown> | null = null;
    let capturedSelect = "";
    const originalFind = Post.find;

    (Post as unknown as { find: typeof Post.find }).find = ((query: Record<string, unknown>) => {
      capturedQuery = query;
      const matches = fixturePosts.filter((p) => {
        if (query.noindex && typeof query.noindex === "object" && "$ne" in query.noindex) {
          if (p.noindex === (query.noindex as { $ne: unknown }).$ne) return false;
        }
        if (query.isRestricted && typeof query.isRestricted === "object" && "$ne" in query.isRestricted) {
          if (p.isRestricted === (query.isRestricted as { $ne: unknown }).$ne) return false;
        }
        if (Array.isArray(query.$or)) {
          const isLive = query.$or.some((branch: Record<string, unknown>) => {
            if (branch.status === "published") return p.status === "published";
            if (branch.status === "scheduled" && branch.scheduledPublishDate) {
              const lte = (branch.scheduledPublishDate as { $lte?: Date }).$lte;
              return p.status === "scheduled" && Boolean(p.scheduledPublishDate && lte && p.scheduledPublishDate <= lte);
            }
            return false;
          });
          if (!isLive) return false;
        }
        return true;
      });

      const chain = {
        sort: () => chain,
        limit: () => chain,
        select: (fields: string) => {
          capturedSelect = fields;
          return chain;
        },
        populate: () => chain,
        lean: async () =>
          matches.map((p) => ({
            ...p,
            author: { name: p.author.name }, // simulates select: 'name'
          })),
      };
      return chain;
    }) as unknown as typeof Post.find;

    try {
      const res = await GET();
      const xml = await res.text();

      assert.equal(res.status, 200);
      assert.deepEqual(capturedQuery?.["isRestricted"], { $ne: true });
      assert.deepEqual(capturedQuery?.["noindex"], { $ne: true });
      assert.equal(capturedSelect.includes("contentJson"), false);

      // Public post present with clean CDATA text and sanitized body (no double-escaping inside <item>)
      const itemBlock = xml.match(/<item>[\s\S]*?<\/item>/)?.[0] || "";
      assert.match(itemBlock, /<!\[CDATA\[Algorithms & Trees 'Guide'\]\]>/);
      assert.match(itemBlock, /<!\[CDATA\[Public summary & overview\]\]>/);
      assert.match(itemBlock, /<p>Public body<\/p>/);
      assert.doesNotMatch(itemBlock, /<script>/i);
      assert.doesNotMatch(itemBlock, /&amp;/);
      assert.doesNotMatch(itemBlock, /&#39;/);

      // Restricted, free-preview-restricted, noindex, draft, future, and email absent
      for (const forbidden of [
        "SECRET_PRO_BODY_NEVER_IN_RSS",
        "RESTRICTED_PREVIEW_BODY_EXCLUDED",
        "NOINDEX_BODY_EXCLUDED",
        "DRAFT_BODY_EXCLUDED",
        "FUTURE_BODY_EXCLUDED",
        "Restricted PRO Article",
        "private-author@example.com",
      ]) {
        assert.equal(xml.includes(forbidden), false, `RSS leaked: ${forbidden}`);
      }
    } finally {
      Post.find = originalFind;
      if (prevSkip === undefined) delete process.env.SKIP_DB_STATIC_PARAMS;
      else process.env.SKIP_DB_STATIC_PARAMS = prevSkip;
    }
  });

  await test("app/feed.xml/route.ts preserves ISR revalidate=3600 and omits email/contentJson", () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), "app", "feed.xml", "route.ts"),
      "utf8",
    );
    assert.match(source, /export\s+const\s+revalidate\s*=\s*3600/);
    assert.doesNotMatch(source, /force-dynamic/);
    assert.doesNotMatch(source, /email/);
    assert.doesNotMatch(source, /contentJson/);
    assert.match(source, /buildPublicFeedFilter\s*\(\s*\)/);
  });

  console.log(`\nALL ${passed} FEED ACCESS TESTS PASSED`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
