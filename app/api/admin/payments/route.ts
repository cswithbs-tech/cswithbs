import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import PaymentRequest from "@/models/PaymentRequest";
import { getPaymentReferenceCode, hasActiveProAccess } from "@/lib/pro-settings";
import {
  doesPaymentNeedReconciliation,
  PROCESSING_LEASE_MS,
} from "@/lib/manual-payment-fulfillment";
import { getPaymentScreenshotApiUrl } from "@/lib/payment-screenshot";
import "@/models/User";

export const dynamic = "force-dynamic";

function isAdminSession(session: { user?: { roles?: string[] } } | null): boolean {
  const roles = session?.user?.roles;
  if (!Array.isArray(roles)) return false;
  return roles.some((r) => ["ADMIN", "SUPER_ADMIN", "admin", "super_admin"].includes(r));
}

export async function GET(req: Request) {
  try {
    const session = (await getServerSession(authOptions)) as {
      user?: { roles?: string[] };
    } | null;
    if (!session || !isAdminSession(session)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const statusFilter = searchParams.get("status");
    const rawPage = Number.parseInt(searchParams.get("page") || "1", 10);
    const rawLimit = Number.parseInt(searchParams.get("limit") || "100", 10);
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 200) : 100;

    await dbConnect();

    const staleBefore = new Date(Date.now() - PROCESSING_LEASE_MS);
    const reconciliationPipelineStages = [
      { $match: { status: "approved" } },
      {
        $lookup: {
          from: "users",
          localField: "user",
          foreignField: "_id",
          as: "_reconcileUser",
        },
      },
      {
        $addFields: {
          _reconcileUserDoc: { $arrayElemAt: ["$_reconcileUser", 0] },
        },
      },
      {
        $match: {
          $or: [
            { _reconcileUserDoc: null },
            { _reconcileUserDoc: { $exists: false } },
            { fulfillmentStatus: "failed" },
            {
              fulfillmentStatus: "processing",
              $or: [
                { fulfillmentLockedAt: null },
                { fulfillmentLockedAt: { $exists: false } },
                { fulfillmentLockedAt: { $lt: staleBefore } },
              ],
            },
            {
              $and: [
                { "_reconcileUserDoc.isPremium": { $ne: true } },
                {
                  $expr: {
                    $not: {
                      $anyElementTrue: {
                        $map: {
                          input: { $ifNull: ["$_reconcileUserDoc.roles", []] },
                          as: "r",
                          in: {
                            $in: [
                              {
                                $cond: [
                                  { $eq: [{ $type: "$$r" }, "string"] },
                                  { $toUpper: "$$r" },
                                  "",
                                ],
                              },
                              ["PREMIUM", "ADMIN", "SUPER_ADMIN", "WRITER"],
                            ],
                          },
                        },
                      },
                    },
                  },
                },
              ],
            },
          ],
        },
      },
    ];

    const query: Record<string, string> = {};
    if (statusFilter && ["pending", "approved", "rejected"].includes(statusFilter)) {
      query.status = statusFilter;
    }

    const [
      requests,
      pendingCount,
      approvedCount,
      rejectedCount,
      reconciliationAgg,
    ] = await Promise.all([
      statusFilter === "needs_reconciliation"
        ? Promise.resolve([])
        : PaymentRequest.find(query)
            .populate("user", "name email image isPremium roles")
            .sort({ createdAt: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .lean(),
      PaymentRequest.countDocuments({ status: "pending" }),
      PaymentRequest.countDocuments({ status: "approved" }),
      PaymentRequest.countDocuments({ status: "rejected" }),
      statusFilter === "needs_reconciliation"
        ? PaymentRequest.aggregate([
            ...reconciliationPipelineStages,
            {
              $facet: {
                total: [{ $count: "count" }],
                rows: [
                  { $sort: { createdAt: -1 } },
                  { $skip: (page - 1) * limit },
                  { $limit: limit },
                  {
                    $project: {
                      _reconcileUser: 0,
                      _reconcileUserDoc: 0,
                    },
                  },
                ],
              },
            },
          ])
        : PaymentRequest.aggregate([
            ...reconciliationPipelineStages,
            { $count: "count" },
          ]),
    ]);

    const reconciliationCount =
      statusFilter === "needs_reconciliation"
        ? (reconciliationAgg?.[0]?.total?.[0]?.count ?? 0)
        : (reconciliationAgg?.[0]?.count ?? 0);

    const sourceDocs =
      statusFilter === "needs_reconciliation"
        ? await PaymentRequest.populate(
            reconciliationAgg?.[0]?.rows || [],
            { path: "user", select: "name email image isPremium roles" },
          )
        : requests;

    const serialized = sourceDocs.map((item: Record<string, unknown>) => {
      const userObj = item.user as unknown as {
        _id?: { toString(): string };
        name?: string;
        email?: string;
        image?: string;
        isPremium?: boolean;
        roles?: string[];
      } | null;
      const userExists = Boolean(userObj?._id);
      const userHasPro = Boolean(
        userObj &&
          hasActiveProAccess({
            isPremium: userObj.isPremium,
            roles: userObj.roles,
          }),
      );
      const needsReconciliation = doesPaymentNeedReconciliation({
        status: item.status as string | undefined,
        fulfillmentStatus: item.fulfillmentStatus as string | undefined,
        fulfillmentLockedAt: item.fulfillmentLockedAt as Date | string | null | undefined,
        userExists,
        userHasPro,
      });

      return {
        _id: String(item._id),
        method: item.method,
        amountLabel: item.amountLabel,
        utrNumber: item.utrNumber,
        referenceCode:
          (item.referenceCode as string | undefined) ||
          (userObj?._id
            ? getPaymentReferenceCode(userObj._id.toString())
            : ""),
        screenshotUrl: getPaymentScreenshotApiUrl(item),
        note: (item.note as string | undefined) || "",
        status: item.status,
        fulfillmentStatus:
          (item.fulfillmentStatus as string | undefined) ||
          (item.status === "approved"
            ? userHasPro
              ? "fulfilled"
              : "pending"
            : item.status === "rejected"
              ? "not_required"
              : "pending"),
        fulfillmentAttempts:
          typeof item.fulfillmentAttempts === "number"
            ? item.fulfillmentAttempts
            : 0,
        fulfillmentLastError: (item.fulfillmentLastError as string | undefined) || "",
        fulfilledAt: item.fulfilledAt
          ? new Date(item.fulfilledAt as Date | string).toISOString()
          : null,
        notificationSent: Boolean(item.notificationSentAt),
        needsReconciliation,
        adminNote: (item.adminNote as string | undefined) || "",
        reviewedBy: (item.reviewedBy as string | undefined) || "",
        reviewedAt: item.reviewedAt
          ? new Date(item.reviewedAt as Date | string).toISOString()
          : null,
        createdAt: item.createdAt
          ? new Date(item.createdAt as Date | string).toISOString()
          : null,
        user: userObj
          ? {
              _id: userObj._id ? userObj._id.toString() : "",
              name: userObj.name || "Unknown User",
              email: userObj.email || "",
              image: userObj.image || "",
              isPremium: userHasPro,
            }
          : null,
      };
    });

    return NextResponse.json({
      requests: serialized,
      counts: {
        pending: pendingCount,
        approved: approvedCount,
        rejected: rejectedCount,
        needsReconciliation: reconciliationCount,
      },
      pagination: { page, limit },
    });
  } catch (error) {
    console.error("Failed to fetch admin payment requests:", error);
    return NextResponse.json(
      { error: "Failed to fetch payment requests" },
      { status: 500 },
    );
  }
}
