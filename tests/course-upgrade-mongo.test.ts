import assert from "node:assert/strict";
import mongoose from "mongoose";
import Subject from "../models/Subject";
import Chapter from "../models/Chapter";
import Note from "../models/Note";
import User from "../models/User";
import {
  buildCourseOutline,
  resolveLessonNavigation,
  UNASSIGNED_GROUP_ID,
} from "../lib/course-outline";
import { evaluateLessonPublishChecklist } from "../lib/lesson-preview";

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

async function main() {
  const dbName = `cswithbs_course_upgrade_test_${Date.now()}`;
  const mongoUri = `mongodb://127.0.0.1:27017/${dbName}`;

  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });
  try {
    await Promise.all([Subject.init(), Chapter.init(), Note.init(), User.init()]);

    const author = await User.create({
      name: "Course Author",
      email: "private-author-email@example.com",
      roles: ["ADMIN"],
      emailVerified: true,
    });

    const dbms = await Subject.create({
      name: "DBMS",
      slug: "dbms",
      status: "published",
    });
    const otherCourse = await Subject.create({
      name: "Operating Systems",
      slug: "os",
      status: "published",
    });

    const [chZero, chTieA, chTieB, chOther] = await Promise.all([
      Chapter.create({ name: "Orientation", slug: "orientation", subject: dbms._id, order: 0 }),
      Chapter.create({ name: "SQL Basics", slug: "sql-basics", subject: dbms._id, order: 1 }),
      Chapter.create({ name: "Joins & Keys", slug: "joins-keys", subject: dbms._id, order: 1 }),
      Chapter.create({ name: "Processes", slug: "processes", subject: otherCourse._id, order: 1 }),
    ]);

    // Seed 105 notes in reverse creation order with large bodies, tied orders,
    // an unassigned live lesson, draft, scheduled, restricted, and SQL / SQL Joins.
    const fillerBody = `<p>${"Lorem ipsum database theory ".repeat(60)}</p>`;
    const docs = [];
    for (let i = 105; i >= 1; i -= 1) {
      let chapter: mongoose.Types.ObjectId | undefined;
      let order = i;
      let status = "published";
      let slug = `lesson-${i}`;
      let title = `Lesson ${i}`;
      let isFreePreview = false;
      let isRestricted = false;
      let scheduledPublishDate: Date | undefined;

      if (i === 1) {
        chapter = chZero._id;
        order = 0;
        slug = "sql";
        title = "SQL";
        isFreePreview = true;
      } else if (i === 2) {
        chapter = chTieB._id;
        order = 1;
        slug = "sql-joins";
        title = "SQL Joins";
      } else if (i === 103) {
        chapter = chTieA._id;
        order = 1;
        status = "draft";
      } else if (i === 104) {
        chapter = chTieA._id;
        order = 1;
        status = "scheduled";
        scheduledPublishDate = new Date(Date.now() + 86_400_000);
      } else if (i === 105) {
        // Pre-existing unassigned live lesson (no chapter)
        chapter = undefined;
        order = 0;
        status = "published";
        isRestricted = true;
      } else {
        chapter = i % 2 === 0 ? chTieB._id : chTieA._id;
        order = Math.floor(i / 2);
      }

      docs.push({
        title,
        slug,
        excerpt: `Excerpt for ${title}`,
        content: fillerBody,
        contentJson: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: `Body ${i} `.repeat(30) }] }],
        },
        subject: dbms._id,
        ...(chapter ? { chapter } : {}),
        order,
        status,
        scheduledPublishDate,
        isFreePreview,
        isRestricted,
        readTime: "3 min read",
        author: author._id,
        resources: [
          {
            title: `Sheet ${i}`,
            type: "PDF",
            url: `https://private.example.com/sheet-${i}.pdf`,
            isPremium: true,
          },
        ],
      });
    }
    await Note.insertMany(docs);

    await test("Mongo: view=curriculum projection & pagination load all 105 rows with zero leaks and smaller payload", async () => {
      const dbQuery = { subject: dbms._id };

      // Baseline full-body page 1 (limit=100, newest first)
      const legacyPage1 = await Note.find(dbQuery)
        .sort({ createdAt: -1 })
        .populate({ path: "subject", model: Subject, select: "name slug" })
        .populate({ path: "chapter", model: Chapter, select: "name slug order" })
        .populate({ path: "author", model: User, select: "name image email" })
        .limit(100)
        .lean();
      const legacyBytes = Buffer.byteLength(JSON.stringify({ notes: legacyPage1 }), "utf8");

      // New narrow curriculum mode across page 1 + page 2
      const total = await Note.countDocuments(dbQuery);
      assert.equal(total, 105);

      const fetchPage = async (page: number) => {
        const rows = await Note.find(dbQuery)
          .select("_id title slug subject chapter order status scheduledPublishDate isFreePreview readTime author")
          .sort({ chapter: 1, order: 1, _id: 1 })
          .skip((page - 1) * 100)
          .limit(100)
          .populate({ path: "author", model: User, select: "name" })
          .lean();
        return rows.map((n) => {
          const row = n as Record<string, unknown>;
          const authorObj = row.author as { _id?: unknown; name?: string } | null | undefined;
          return {
            _id: String(row._id),
            title: String(row.title || ""),
            slug: String(row.slug || ""),
            subject: row.subject ? String(row.subject) : "",
            chapter: row.chapter ? String(row.chapter) : null,
            order: typeof row.order === "number" && Number.isFinite(row.order) ? row.order : 0,
            status: String(row.status || "draft"),
            scheduledPublishDate: row.scheduledPublishDate
              ? new Date(row.scheduledPublishDate as string | Date).toISOString()
              : null,
            isFreePreview: Boolean(row.isFreePreview),
            readTime: String(row.readTime || "1 min read"),
            author: authorObj
              ? {
                  _id: authorObj._id ? String(authorObj._id) : undefined,
                  name: String(authorObj.name || ""),
                }
              : null,
          };
        });
      };

      const page1 = await fetchPage(1);
      const page2 = await fetchPage(2);
      const newPage1Bytes = Buffer.byteLength(JSON.stringify({ notes: page1 }), "utf8");
      const newTotalBytes = Buffer.byteLength(
        JSON.stringify({ notes: [...page1, ...page2] }),
        "utf8",
      );

      console.log(
        `PAYLOAD_BYTES: legacy_page1=${legacyBytes} curriculum_page1=${newPage1Bytes} curriculum_all_105=${newTotalBytes}`,
      );

      assert.equal(page1.length, 100);
      assert.equal(page2.length, 5);
      assert.ok(newPage1Bytes < legacyBytes / 4, "expected narrow projection to be >4x smaller");

      const combined = [...page1, ...page2];
      const uniqueIds = new Set(combined.map((r) => r._id));
      assert.equal(uniqueIds.size, 105);

      const serialized = JSON.stringify(combined);
      assert.doesNotMatch(serialized, /Lorem ipsum database theory/);
      assert.doesNotMatch(serialized, /private-author-email@example\.com/);
      assert.doesNotMatch(serialized, /private\.example\.com\/sheet-/);
      assert.doesNotMatch(serialized, /contentJson/);

      // Shared outline agrees across all 105 rows
      const chapters = [chZero, chTieA, chTieB].map((c) => ({
        _id: String(c._id),
        name: c.name,
        slug: c.slug,
        order: c.order,
      }));
      const outline = buildCourseOutline({ chapters, notes: combined, unassignedLabel: "Unassigned" });
      assert.equal(outline.totalNotes, 105);
      assert.equal(outline.groups[0]._id, String(chZero._id));
      assert.equal(outline.groups[outline.groups.length - 1]._id, UNASSIGNED_GROUP_ID);
      assert.equal(outline.unassignedNotes.length, 1);

      const sqlNav = resolveLessonNavigation(outline.flatNotes, "sql");
      assert.equal(sqlNav.activeNote?.slug, "sql");
      assert.equal(sqlNav.activeIndex, 0);
      const joinsNav = resolveLessonNavigation(outline.flatNotes, "sql-joins");
      assert.equal(joinsNav.activeNote?.slug, "sql-joins");
      assert.ok(joinsNav.activeIndex > sqlNav.activeIndex);
    });

    await test("Mongo: chapter placement validation, $unset clear, and pre-existing unassigned preservation", async () => {
      // Mismatched chapter (belongs to OS, not DBMS) must fail Chapter.exists
      const mismatched = await Chapter.exists({ _id: chOther._id, subject: dbms._id });
      assert.equal(mismatched, null);

      const validMatch = await Chapter.exists({ _id: chTieA._id, subject: dbms._id });
      assert.ok(validMatch);

      // Clearing a draft chapter uses $unset
      const draft = await Note.findOne({ subject: dbms._id, status: "draft" });
      assert.ok(draft?.chapter);
      const cleared = await Note.findByIdAndUpdate(
        draft!._id,
        { $unset: { chapter: 1 } },
        { returnDocument: "after" },
      ).lean();
      assert.equal((cleared as Record<string, unknown>)?.chapter, undefined);

      // New draft publishing without chapter is blocked by checklist
      const publishBlocked = evaluateLessonPublishChecklist({
        title: draft!.title,
        slug: draft!.slug,
        subject: String(dbms._id),
        chapter: "",
        content: draft!.content,
        status: "published",
        isExistingUnassigned: false,
      });
      assert.ok(publishBlocked.blockers.some((b) => b.key === "chapter"));

      // Pre-existing unassigned live lesson allows unrelated edit (e.g., title update)
      const unassignedLive = await Note.findOne({
        subject: dbms._id,
        chapter: { $exists: false },
        status: "published",
      });
      assert.ok(unassignedLive);
      const unrelatedEdit = evaluateLessonPublishChecklist({
        title: "Updated Unassigned Title",
        slug: unassignedLive!.slug,
        subject: String(dbms._id),
        chapter: "",
        content: unassignedLive!.content,
        status: "published",
        isExistingUnassigned: true,
      });
      assert.equal(unrelatedEdit.blockers.length, 0);
    });

    console.log(`\nALL ${passed} COURSE UPGRADE MONGO TESTS PASSED`);
  } finally {
    await mongoose.connection.dropDatabase().catch(() => undefined);
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
