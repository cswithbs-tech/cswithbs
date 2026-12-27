import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  canReadRestrictedPost,
  isPostPaywalled,
  redactRestrictedPost,
} from "../lib/post-access";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const AUTHOR_ID = "664c1234567890abcdef0001";
const OTHER_USER_ID = "664c1234567890abcdef0002";

const restrictedPost = {
  _id: "664c1234567890abcdef1000",
  title: "Deep Systems Guide",
  excerpt: "Public summary only",
  content: "<p>Full secret PRO body</p>",
  contentJson: { type: "doc", content: [{ type: "paragraph" }] },
  isRestricted: true,
  isFreePreview: false,
  author: AUTHOR_ID,
};

test("isPostPaywalled respects isRestricted and isFreePreview override", () => {
  assert.equal(isPostPaywalled(restrictedPost), true);
  assert.equal(
    isPostPaywalled({ ...restrictedPost, isFreePreview: true }),
    false,
  );
  assert.equal(
    isPostPaywalled({ ...restrictedPost, isRestricted: false }),
    false,
  );
  assert.equal(
    isPostPaywalled({ ...restrictedPost, isRestricted: undefined }),
    false,
  );
});

test("guest cannot read restricted post, can read free preview and normal post", () => {
  assert.equal(canReadRestrictedPost(restrictedPost, null), false);
  assert.equal(canReadRestrictedPost(restrictedPost, undefined), false);
  assert.equal(
    canReadRestrictedPost({ ...restrictedPost, isFreePreview: true }, null),
    true,
  );
  assert.equal(
    canReadRestrictedPost({ ...restrictedPost, isRestricted: false }, null),
    true,
  );
});

test("free authenticated user cannot read restricted post", () => {
  assert.equal(
    canReadRestrictedPost(restrictedPost, {
      id: OTHER_USER_ID,
      roles: ["USER"],
      isPremium: false,
    }),
    false,
  );
});

test("active PRO users (lifetime, role-based, and unexpired dated) can read restricted post", () => {
  const futureDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  assert.equal(
    canReadRestrictedPost(restrictedPost, {
      id: OTHER_USER_ID,
      roles: ["USER"],
      isPremium: true,
      premiumExpiryDate: null,
    }),
    true,
  );
  assert.equal(
    canReadRestrictedPost(restrictedPost, {
      id: OTHER_USER_ID,
      roles: ["PREMIUM"],
      isPremium: false,
    }),
    true,
  );
  assert.equal(
    canReadRestrictedPost(restrictedPost, {
      id: OTHER_USER_ID,
      roles: ["USER"],
      isPremium: true,
      premiumExpiryDate: futureDate,
    }),
    true,
  );
});

test("expired PRO user cannot read restricted post", () => {
  assert.equal(
    canReadRestrictedPost(restrictedPost, {
      id: OTHER_USER_ID,
      roles: ["PREMIUM"],
      isPremium: true,
      premiumExpiryDate: "2020-01-01T00:00:00.000Z",
    }),
    false,
  );
});

test("author can read own restricted post (string and populated author)", () => {
  assert.equal(
    canReadRestrictedPost(restrictedPost, {
      id: AUTHOR_ID,
      roles: ["USER"],
      isPremium: false,
    }),
    true,
  );
  assert.equal(
    canReadRestrictedPost(
      {
        ...restrictedPost,
        author: { _id: AUTHOR_ID, toString: () => "[object Object]" },
      },
      {
        id: AUTHOR_ID,
        roles: ["USER"],
        isPremium: false,
      },
    ),
    true,
  );
});

test("staff and administrators can read restricted post", () => {
  for (const role of ["WRITER", "ADMIN", "SUPER_ADMIN"]) {
    assert.equal(
      canReadRestrictedPost(restrictedPost, {
        id: OTHER_USER_ID,
        roles: [role],
        isPremium: false,
      }),
      true,
    );
  }
});

test("redactRestrictedPost strips content and contentJson and sets isLocked", () => {
  const redacted = redactRestrictedPost(restrictedPost);
  assert.equal(redacted.content, "");
  assert.equal(redacted.contentJson, null);
  assert.equal(redacted.isLocked, true);
  assert.equal(redacted.excerpt, restrictedPost.excerpt);
  assert.equal(redacted.title, restrictedPost.title);
});

test("blog post page preserves ISR and gates ArticleContent behind RestrictedPostGate", () => {
  const pagePath = path.join(
    process.cwd(),
    "app",
    "(main)",
    "blog",
    "[slug]",
    "page.tsx",
  );
  const source = fs.readFileSync(pagePath, "utf8");
  assert.match(source, /export\s+const\s+revalidate\s*=\s*3600/);
  assert.doesNotMatch(source, /getServerSession/);
  assert.match(source, /isPostPaywalled\s*\(\s*post\s*\)/);
  assert.match(source, /isPaywalled\s*\?\s*\(\s*<RestrictedPostGate/);
  assert.match(source, /<ArticleContent/);
});

console.log(`\nALL ${passed} POST ACCESS TESTS PASSED`);
