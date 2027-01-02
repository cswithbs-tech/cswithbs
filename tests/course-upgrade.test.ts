import assert from "node:assert/strict";
import {
  buildCourseOutline,
  findDuplicateOrders,
  resolveLessonNavigation,
  UNASSIGNED_GROUP_ID,
} from "../lib/course-outline";
import {
  isMalformedAnchorId,
  lessonAnchor,
  resolveHeadingAnchor,
} from "../lib/lesson-anchor";
import {
  buildLessonGuestTeaser,
  evaluateLessonPublishChecklist,
  hasMeaningfulLessonContent,
  isLegacyAutoBlogCanonical,
  resolveLessonCanonicalUrl,
} from "../lib/lesson-preview";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

function main() {
  // ---------------------------------------------------------------------------
  // 1. lib/course-outline.ts
  // ---------------------------------------------------------------------------
  test("buildCourseOutline preserves numeric order 0 and prevents tied chapter interleaving", () => {
    const chapters = [
      { _id: "ch-b", name: "Chapter B", order: 1 },
      { _id: "ch-zero", name: "Zero Start", order: 0 },
      { _id: "ch-a", name: "Chapter A", order: 1 },
    ];
    const notes = [
      { _id: "n4", title: "B2", slug: "b2", chapter: "ch-b", order: 2 },
      { _id: "n3", title: "A2", slug: "a2", chapter: "ch-a", order: 2 },
      { _id: "n2", title: "B1", slug: "b1", chapter: "ch-b", order: 0 },
      { _id: "n1", title: "A1", slug: "a1", chapter: "ch-a", order: 1 },
      { _id: "n0", title: "Intro 0", slug: "intro-0", chapter: "ch-zero", order: 0 },
      { _id: "nx", title: "Orphan", slug: "orphan", chapter: "deleted-ch", order: 0 },
    ];

    const outline = buildCourseOutline({
      chapters,
      notes,
      unassignedLabel: "Other lessons",
    });

    assert.deepEqual(
      outline.groups.map((g) => g._id),
      ["ch-zero", "ch-a", "ch-b", UNASSIGNED_GROUP_ID],
    );
    assert.equal(outline.groups[3].name, "Other lessons");
    assert.equal(outline.groups[3].isVirtualUnassigned, true);
    assert.deepEqual(
      outline.flatNotes.map((n) => n.slug),
      ["intro-0", "a1", "a2", "b1", "b2", "orphan"],
    );
    assert.equal(outline.totalNotes, 6);
    assert.equal(outline.unassignedNotes.length, 1);
  });

  test("resolveLessonNavigation uses exact slug match (/sql vs /sql-joins) and crosses chapters", () => {
    const flatNotes = [
      { slug: "sql" },
      { slug: "sql-joins" },
      { slug: "transactions" },
    ];

    const sqlNav = resolveLessonNavigation(flatNotes, "sql");
    assert.equal(sqlNav.activeIndex, 0);
    assert.equal(sqlNav.prevNote, null);
    assert.equal(sqlNav.nextNote?.slug, "sql-joins");

    const joinsNav = resolveLessonNavigation(flatNotes, "sql-joins");
    assert.equal(joinsNav.activeIndex, 1);
    assert.equal(joinsNav.prevNote?.slug, "sql");
    assert.equal(joinsNav.nextNote?.slug, "transactions");

    const missing = resolveLessonNavigation(flatNotes, "sql-join");
    assert.equal(missing.activeIndex, -1);
    assert.equal(missing.activeNote, null);
  });

  test("findDuplicateOrders detects tied numeric orders including 0", () => {
    const dupes = findDuplicateOrders([
      { order: 0 },
      { order: 0 },
      { order: 1 },
      { order: 2 },
      { order: 2 },
      { order: null },
    ]);
    assert.deepEqual([...dupes].sort((a, b) => a - b), [0, 2]);
  });

  // ---------------------------------------------------------------------------
  // 2. lib/lesson-anchor.ts
  // ---------------------------------------------------------------------------
  test("lessonAnchor handles Bengali Unicode headings without collapsing to '-'", () => {
    const used = new Set<string>();
    const defId = lessonAnchor("সংজ্ঞা", used);
    const exId = lessonAnchor("উদাহরণ", used);
    const defId2 = lessonAnchor("সংজ্ঞা", used);

    assert.equal(defId, "সংজ্ঞা".normalize("NFC"));
    assert.equal(exId, "উদাহরণ".normalize("NFC"));
    assert.notEqual(defId, "-");
    assert.notEqual(exId, "-");
    assert.notEqual(defId, exId);
    assert.equal(defId2, `${"সংজ্ঞা".normalize("NFC")}-2`);
  });

  test("lessonAnchor deduplicates repeated English headings using a fresh per-lesson Set", () => {
    const usedA = new Set<string>();
    assert.equal(lessonAnchor("Example", usedA), "example");
    assert.equal(lessonAnchor("Example", usedA), "example-2");
    assert.equal(lessonAnchor("Example", usedA), "example-3");

    const usedB = new Set<string>();
    assert.equal(lessonAnchor("Example", usedB), "example");
  });

  test("resolveHeadingAnchor replaces malformed IDs and preserves unique valid ones", () => {
    assert.equal(isMalformedAnchorId("-"), true);
    assert.equal(isMalformedAnchorId("---"), true);
    assert.equal(isMalformedAnchorId("   "), true);
    assert.equal(isMalformedAnchorId("left-join"), false);

    const used = new Set<string>();
    assert.equal(resolveHeadingAnchor("custom-id", "Ignored Title", used), "custom-id");
    assert.equal(resolveHeadingAnchor("custom-id", "Left Join", used), "left-join");
    assert.equal(resolveHeadingAnchor("-", "উদাহরণ", used), "উদাহরণ".normalize("NFC"));
    assert.equal(resolveHeadingAnchor("---", "   ", used), "section");
  });

  // ---------------------------------------------------------------------------
  // 3. lib/lesson-preview.ts
  // ---------------------------------------------------------------------------
  test("buildLessonGuestTeaser slices first 3 nodes or falls back to excerpt", () => {
    const doc = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "1" }] },
        { type: "paragraph", content: [{ type: "text", text: "2" }] },
        { type: "paragraph", content: [{ type: "text", text: "3" }] },
        { type: "paragraph", content: [{ type: "text", text: "4-secret" }] },
      ],
    };
    const teaser = buildLessonGuestTeaser(doc, "Fallback excerpt");
    assert.equal(teaser.content?.length, 3);
    assert.doesNotMatch(JSON.stringify(teaser), /4-secret/);

    const fallback = buildLessonGuestTeaser(null, "Short summary");
    assert.equal(fallback.content?.[0]?.content?.[0]?.text, "Short summary");

    const defaultFallback = buildLessonGuestTeaser({ type: "doc", content: [] }, "   ");
    assert.equal(
      defaultFallback.content?.[0]?.content?.[0]?.text,
      "Unlock the full lesson to read more.",
    );
  });

  test("hasMeaningfulLessonContent supports media, code, math, diagram, table, and resource-only lessons", () => {
    for (const nodeType of ["image", "youtube", "codeBlock", "mathEquation", "mermaid", "table"]) {
      assert.equal(
        hasMeaningfulLessonContent({
          contentJson: { type: "doc", content: [{ type: nodeType }] },
        }),
        true,
        `expected meaningful: ${nodeType}`,
      );
    }
    assert.equal(
      hasMeaningfulLessonContent({
        content: "",
        resources: [{ title: "SQL Cheat Sheet", url: "https://example.com/sql.pdf" }],
      }),
      true,
    );
    assert.equal(
      hasMeaningfulLessonContent({
        content: "<p>   &nbsp; </p>",
        contentJson: { type: "doc", content: [{ type: "paragraph" }] },
        resources: [],
      }),
      false,
    );
  });

  test("evaluateLessonPublishChecklist checks lesson rules without imposing blog cover/excerpt", () => {
    const validLesson = evaluateLessonPublishChecklist({
      title: "SQL Joins",
      slug: "sql-joins",
      subject: "subj-1",
      chapter: "chap-1",
      contentJson: {
        type: "doc",
        content: [{ type: "codeBlock", content: [{ type: "text", text: "SELECT 1;" }] }],
      },
      status: "published",
      order: 1,
      siblingOrders: [1, 2],
      canonicalUrl: "https://www.cswithbs.com/blog/sql-joins",
    });
    assert.equal(validLesson.blockers.length, 0);
    assert.ok(validLesson.warnings.some((w) => w.key === "headings"));
    assert.ok(validLesson.warnings.some((w) => w.key === "order_tie"));
    assert.ok(validLesson.warnings.some((w) => w.key === "legacy_canonical"));

    const missingPlacementAndSchedule = evaluateLessonPublishChecklist({
      title: "Draft Lesson",
      slug: "draft-lesson",
      subject: "subj-1",
      chapter: "",
      content: "<p>Body</p>",
      status: "scheduled",
      scheduledPublishDate: "not-a-date",
      resources: [{ title: "   ", url: "https://example.com/a.pdf" }],
    });
    const blockerKeys = missingPlacementAndSchedule.blockers.map((b) => b.key);
    assert.ok(blockerKeys.includes("chapter"));
    assert.ok(blockerKeys.includes("schedule"));
    assert.ok(blockerKeys.includes("resources"));

    const existingUnassigned = evaluateLessonPublishChecklist({
      title: "Legacy Live",
      slug: "legacy-live",
      subject: "subj-1",
      chapter: "",
      content: "<p>Body</p>",
      status: "published",
      isExistingUnassigned: true,
    });
    assert.equal(existingUnassigned.blockers.length, 0);
  });

  test("legacy /blog/ canonical detection and default course canonical resolution", () => {
    assert.equal(isLegacyAutoBlogCanonical("https://www.cswithbs.com/blog/sql-joins", "sql-joins"), true);
    assert.equal(isLegacyAutoBlogCanonical("/blog/sql-joins", "sql-joins"), true);
    assert.equal(isLegacyAutoBlogCanonical("https://www.cswithbs.com/blog/other-post", "sql-joins"), false);
    assert.equal(isLegacyAutoBlogCanonical("https://www.cswithbs.com/courses/dbms/sql-joins", "sql-joins"), false);

    assert.equal(
      resolveLessonCanonicalUrl({
        canonicalUrl: "",
        courseSlug: "dbms",
        lessonSlug: "sql-joins",
        siteUrl: "https://www.cswithbs.com/",
      }),
      "https://www.cswithbs.com/courses/dbms/sql-joins",
    );
    assert.equal(
      resolveLessonCanonicalUrl({
        canonicalUrl: "https://docs.example.com/sql-joins",
        courseSlug: "dbms",
        lessonSlug: "sql-joins",
        siteUrl: "https://www.cswithbs.com",
      }),
      "https://docs.example.com/sql-joins",
    );
  });

  console.log(`\nALL ${passed} COURSE UPGRADE UNIT TESTS PASSED`);
}

main();
