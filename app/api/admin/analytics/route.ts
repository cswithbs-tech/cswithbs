import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Visitor from '@/models/Visitor';
import PageView from '@/models/PageView';
import User from '@/models/User';
import Comment from '@/models/Comment';
import Post from '@/models/Post';
import Subscriber from '@/models/Subscriber';
import Subject from '@/models/Subject';
import Note from '@/models/Note';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { normalizeCountry } from '@/lib/country';
import { CUSTOM_TRACKING_ENABLED, disabledFeatureResponse } from '@/lib/features';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  if (!CUSTOM_TRACKING_ENABLED) {
    return disabledFeatureResponse('Custom Visitor Tracking');
  }

  try {
    const session = await getServerSession(authOptions);
    const userRoles = (session?.user as any)?.roles || [];
    const hasAdminRole = Array.isArray(userRoles) ? userRoles.some((r) => ['ADMIN', 'SUPER_ADMIN', 'admin', 'super_admin'].includes(r)) : ['admin', 'super_admin'].includes(userRoles);
    if (!session || !hasAdminRole) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    await dbConnect();

    const { searchParams } = new URL(request.url);
    const range = searchParams.get('range') || '7d';

    let startDate = new Date();
    let dateFormat = "%Y-%m-%d";

    // Determine Date Range
    switch (range) {
      case '24h':
        startDate = new Date(Date.now() - 24 * 60 * 60 * 1000);
        dateFormat = "%Y-%m-%dT%H:00"; 
        break;
      case '7d':
        startDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
        dateFormat = "%Y-%m-%d";
        break;
      case '30d':
        startDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        dateFormat = "%Y-%m-%d";
        break;
      case '6m':
        startDate = new Date(Date.now() - 6 * 30 * 24 * 60 * 60 * 1000);
        dateFormat = "%Y-%m"; 
        break;
      case '1y':
        startDate = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
        dateFormat = "%Y-%m";
        break;
      default:
        startDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    }

    // Group PageViews by (visitorId, UTC day) and cap each daily session at 4h
    // so returning visitors days apart don't inflate avgSessionDuration to hundreds of hours.
    const [
      historyVisitors,
      historyViews,
      historyNew,
      historyReturning,
      totalInRange,
      newInRange,
      returningInRange,
      pages,
      referrers,
      devices,
      os,
      browsers,
      rawCountries,
      liveUsers,
      sessionStats,
      historySignups,
      historyComments,
      totalUsers,
      totalComments,
      totalSubscribers,
      totalVisitorsAllTime,
      totalCourses,
      totalLessons,
      likesAggregation,
      noteLikesAggregation,
    ] = await Promise.all([
      PageView.aggregate([
        { $match: { createdAt: { $gte: startDate } } },
        {
          $group: {
            _id: { $dateToString: { format: dateFormat, date: "$createdAt" } },
            visitors: { $addToSet: "$visitorId" },
          },
        },
        { $project: { _id: 1, count: { $size: "$visitors" } } },
        { $sort: { _id: 1 } },
      ]),
      PageView.aggregate([
        { $match: { createdAt: { $gte: startDate } } },
        {
          $group: {
            _id: { $dateToString: { format: dateFormat, date: "$createdAt" } },
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      Visitor.aggregate([
        { $match: { createdAt: { $gte: startDate } } },
        {
          $group: {
            _id: { $dateToString: { format: dateFormat, date: "$createdAt" } },
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      Visitor.aggregate([
        { $match: { lastSeen: { $gte: startDate }, visitCount: { $gt: 1 } } },
        {
          $group: {
            _id: { $dateToString: { format: dateFormat, date: "$lastSeen" } },
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      Visitor.countDocuments({ lastSeen: { $gte: startDate } }),
      Visitor.countDocuments({ createdAt: { $gte: startDate } }),
      Visitor.countDocuments({ lastSeen: { $gte: startDate }, visitCount: { $gt: 1 } }),
      PageView.aggregate([
        { $match: { createdAt: { $gte: startDate } } },
        { $group: { _id: "$path", count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
      ]),
      Visitor.aggregate([
        { $match: { lastSeen: { $gte: startDate } } },
        { $group: { _id: "$referrer", count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
      ]),
      Visitor.aggregate([
        { $match: { lastSeen: { $gte: startDate } } },
        { $group: { _id: "$device", count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      Visitor.aggregate([
        { $match: { lastSeen: { $gte: startDate } } },
        { $group: { _id: "$os", count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      Visitor.aggregate([
        { $match: { lastSeen: { $gte: startDate } } },
        { $group: { _id: "$browser", count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      Visitor.aggregate([
        { $match: { lastSeen: { $gte: startDate } } },
        { $group: { _id: "$country", count: { $sum: 1 } } },
      ]),
      Visitor.countDocuments({
        lastSeen: { $gte: new Date(Date.now() - 15 * 60 * 1000) },
      }),
      PageView.aggregate([
        { $match: { createdAt: { $gte: startDate } } },
        {
          $group: {
            _id: {
              visitorId: "$visitorId",
              day: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
            },
            firstVisit: { $min: "$createdAt" },
            lastVisit: { $max: "$createdAt" },
            views: { $sum: 1 },
          },
        },
        {
          $project: {
            duration: {
              $min: [
                { $subtract: ["$lastVisit", "$firstVisit"] },
                4 * 60 * 60 * 1000,
              ],
            },
            views: 1,
          },
        },
        { $group: { _id: null, avgDuration: { $avg: "$duration" } } },
      ]),
      User.aggregate([
        { $match: { createdAt: { $gte: startDate } } },
        {
          $group: {
            _id: { $dateToString: { format: dateFormat, date: "$createdAt" } },
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      Comment.aggregate([
        { $match: { createdAt: { $gte: startDate } } },
        {
          $group: {
            _id: { $dateToString: { format: dateFormat, date: "$createdAt" } },
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      User.countDocuments({}),
      Comment.countDocuments({}),
      Subscriber.countDocuments({}),
      Visitor.countDocuments({}),
      Subject.countDocuments({}),
      Note.countDocuments({}),
      Post.aggregate([{ $group: { _id: null, totalLikes: { $sum: "$likes" } } }]),
      Note.aggregate([{ $group: { _id: null, totalLikes: { $sum: "$likes" } } }]),
    ]);

    const bounceRate = 0;

    const countryMap = new Map<string, { code: string; name: string; count: number }>();
    for (const raw of (rawCountries || [])) {
      if (!raw._id || raw._id === "Unknown") continue;
      const { code, name } = normalizeCountry(raw._id);
      if (!code || code === "UN") continue;

      const existing = countryMap.get(code);
      if (existing) {
        existing.count += raw.count;
      } else {
        countryMap.set(code, { code, name, count: raw.count });
      }
    }

    const countries = Array.from(countryMap.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 10)
      .map(c => ({
        _id: c.code,
        code: c.code,
        name: c.name,
        country: c.name,
        count: c.count
      }));

    const avgSessionDuration = sessionStats.length > 0 ? Math.round(sessionStats[0].avgDuration / 1000) : 0;

    const postLikes = likesAggregation.length > 0 ? likesAggregation[0].totalLikes : 0;
    const noteLikes = noteLikesAggregation.length > 0 ? noteLikesAggregation[0].totalLikes : 0;
    const totalLikes = postLikes + noteLikes;

    return NextResponse.json({
        history: historyVisitors, // Visitors
        historyViews, // Page Views
        historyNew, // New Users (Traffic)
        historyReturning, // Returning Users (Traffic)
        historySignups, // Registered User Signups
        historyComments, // Comments
        stats: {
            total: totalInRange, // Unique Active Visitors
            new: newInRange,
            returning: returningInRange,
            bounceRate,
            live: liveUsers,
            avgDuration: avgSessionDuration,
            // Growth & Community Stats
            totalUsers,
            totalComments,
            totalLikes,
            totalSubscribers,
            totalVisitorsAllTime,
            totalCourses,
            totalLessons,
            // Calculate a simple conversion rate for the period (Signups / Unique Visitors)
            conversionRate: totalInRange > 0 
                ? ((historySignups.reduce((acc, curr) => acc + curr.count, 0) / totalInRange) * 100).toFixed(2) 
                : 0
        },
        pages,
        referrers,
        devices,
        os,
        browsers,
        countries
    });

  } catch (error) {
    console.error("Admin analytics error:", error);
    return NextResponse.json({ error: "Failed to fetch analytics" }, { status: 500 });
  }
}
