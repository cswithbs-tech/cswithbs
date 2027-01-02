import crypto from "node:crypto";
import mongoose from "mongoose";
import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import Post from "@/models/Post";
import User from "@/models/User";
import GuestPostLike from "@/models/GuestPostLike";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { getClientIp } from "@/lib/security";
import { checkSharedRateLimit } from "@/lib/rate-limit";

const GUEST_COOKIE_NAME = "cswithbs_guest_id";
const GUEST_TOKEN_REGEX = /^[a-f0-9]{48}$/;

function parseGuestTokenFromCookie(header: string | null): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const name = part.slice(0, eqIdx).trim();
    if (name !== GUEST_COOKIE_NAME) continue;
    const value = part.slice(eqIdx + 1).trim();
    return GUEST_TOKEN_REGEX.test(value) ? value : null;
  }
  return null;
}

function hashGuestToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function attachGuestCookie(res: NextResponse, token: string): void {
  res.cookies.set(GUEST_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    secure: process.env.NODE_ENV === "production",
  });
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ip = getClientIp(req);
    const rl = await checkSharedRateLimit(`post-like:${ip}`, 20, 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many requests" },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } },
      );
    }

    const { id } = await params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid post ID" }, { status: 400 });
    }

    const session = await getServerSession(authOptions);
    await dbConnect();

    let body: Record<string, unknown> | null = null;
    try {
      const parsed = await req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch {
      body = null;
    }

    const action = body?.action;

    if (!session) {
      // Guest Mode: Require explicit action + persistent server-side guest identity (idempotent per cookie/post)
      if (action !== "like" && action !== "unlike") {
        return NextResponse.json(
          { error: "Invalid action. Expected 'like' or 'unlike'." },
          { status: 400 }
        );
      }

      const existingPost = await Post.findById(id).select("likes").lean();
      if (!existingPost) {
        return NextResponse.json({ error: "Post not found" }, { status: 404 });
      }

      const postObjId = new mongoose.Types.ObjectId(id);
      const existingToken = parseGuestTokenFromCookie(req.headers.get("cookie"));

      if (action === "unlike") {
        if (!existingToken) {
          return NextResponse.json({
            likes: existingPost.likes,
            hasLiked: false,
            message: "Unliked",
          });
        }

        const deleted = await GuestPostLike.findOneAndDelete({
          postId: postObjId,
          guestIdHash: hashGuestToken(existingToken),
        }).lean();

        if (!deleted) {
          return NextResponse.json({
            likes: existingPost.likes,
            hasLiked: false,
            message: "Unliked",
          });
        }

        let updatedPost;
        try {
          updatedPost = await Post.findOneAndUpdate(
            { _id: id, likes: { $gt: 0 } },
            { $inc: { likes: -1 } },
            { returnDocument: "after", timestamps: false },
          ).select("likes");
        } catch (decErr) {
          // Compensate so guest like record and counter do not drift
          await GuestPostLike.create({
            postId: postObjId,
            guestIdHash: hashGuestToken(existingToken),
          }).catch(() => {});
          throw decErr;
        }

        return NextResponse.json({
          likes: updatedPost ? updatedPost.likes : existingPost.likes,
          hasLiked: false,
          message: "Unliked",
        });
      }

      // action === "like"
      const isNewGuest = !existingToken;
      const guestToken = existingToken ?? crypto.randomBytes(24).toString("hex");
      const guestIdHash = hashGuestToken(guestToken);

      let inserted = false;
      try {
        await GuestPostLike.create({ postId: postObjId, guestIdHash });
        inserted = true;
      } catch (dupErr: unknown) {
        const mongoErr = dupErr as { code?: number };
        if (mongoErr?.code !== 11000) {
          throw dupErr;
        }
      }

      let likes = existingPost.likes;
      if (inserted) {
        let updatedPost;
        try {
          updatedPost = await Post.findByIdAndUpdate(
            id,
            { $inc: { likes: 1 } },
            { returnDocument: "after", timestamps: false },
          ).select("likes");
        } catch (incErr) {
          await GuestPostLike.deleteOne({ postId: postObjId, guestIdHash }).catch(() => {});
          throw incErr;
        }
        if (!updatedPost) {
          await GuestPostLike.deleteOne({ postId: postObjId, guestIdHash });
          return NextResponse.json({ error: "Post not found" }, { status: 404 });
        }
        likes = updatedPost.likes;
      }

      const res = NextResponse.json({
        likes,
        hasLiked: true,
        message: "Liked",
      });
      if (isNewGuest) {
        attachGuestCookie(res, guestToken);
      }
      return res;
    }

    // Authenticated Mode: atomic conditional updates prevent read-modify-write race conditions
    const userId = (session.user as { id?: string } | undefined)?.id;
    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const postExists = await Post.exists({ _id: id });
    if (!postExists) {
      return NextResponse.json({ error: "Post not found" }, { status: 404 });
    }

    const postObjId = new mongoose.Types.ObjectId(id);

    const tryLike = async () => {
      const updatedUser = await User.findOneAndUpdate(
        { _id: userId, likedPosts: { $ne: postObjId } },
        { $addToSet: { likedPosts: postObjId } },
        { new: true }
      ).select("_id");

      if (!updatedUser) return null;

      let updatedPost;
      try {
        updatedPost = await Post.findByIdAndUpdate(
          id,
          { $inc: { likes: 1 } },
          { returnDocument: "after", timestamps: false }
        ).select("likes");
      } catch (incErr) {
        await User.findByIdAndUpdate(userId, { $pull: { likedPosts: postObjId } }).catch(() => {});
        throw incErr;
      }

      if (!updatedPost) {
        await User.findByIdAndUpdate(userId, { $pull: { likedPosts: postObjId } });
        return "post_not_found" as const;
      }

      return { likes: updatedPost.likes, hasLiked: true, message: "Liked" };
    };

    const tryUnlike = async () => {
      const updatedUser = await User.findOneAndUpdate(
        { _id: userId, likedPosts: postObjId },
        { $pull: { likedPosts: postObjId } },
        { new: true }
      ).select("_id");

      if (!updatedUser) return null;

      let updatedPost;
      try {
        updatedPost = await Post.findOneAndUpdate(
          { _id: id, likes: { $gt: 0 } },
          { $inc: { likes: -1 } },
          { returnDocument: "after", timestamps: false }
        ).select("likes");
      } catch (decErr) {
        await User.findByIdAndUpdate(userId, { $addToSet: { likedPosts: postObjId } }).catch(() => {});
        throw decErr;
      }

      if (!updatedPost) {
        updatedPost = await Post.findById(id).select("likes");
      }

      if (!updatedPost) {
        return "post_not_found" as const;
      }

      return { likes: updatedPost.likes, hasLiked: false, message: "Unliked" };
    };

    // Honor explicit action idempotently when supplied; otherwise perform atomic conditional toggle
    if (action === "like") {
      const likeResult = await tryLike();
      if (likeResult === "post_not_found") {
        return NextResponse.json({ error: "Post not found" }, { status: 404 });
      }
      if (likeResult) {
        return NextResponse.json(likeResult, { status: 200 });
      }
      const userExists = await User.exists({ _id: userId });
      if (!userExists) {
        return NextResponse.json({ error: "User not found" }, { status: 404 });
      }
      const currentPost = await Post.findById(id).select("likes").lean();
      if (!currentPost) {
        return NextResponse.json({ error: "Post not found" }, { status: 404 });
      }
      return NextResponse.json(
        { likes: currentPost.likes, hasLiked: true, message: "Liked" },
        { status: 200 }
      );
    }

    if (action === "unlike") {
      const unlikeResult = await tryUnlike();
      if (unlikeResult === "post_not_found") {
        return NextResponse.json({ error: "Post not found" }, { status: 404 });
      }
      if (unlikeResult) {
        return NextResponse.json(unlikeResult, { status: 200 });
      }
      const userExists = await User.exists({ _id: userId });
      if (!userExists) {
        return NextResponse.json({ error: "User not found" }, { status: 404 });
      }
      const currentPost = await Post.findById(id).select("likes").lean();
      if (!currentPost) {
        return NextResponse.json({ error: "Post not found" }, { status: 404 });
      }
      return NextResponse.json(
        { likes: currentPost.likes, hasLiked: false, message: "Unliked" },
        { status: 200 }
      );
    }

    if (action !== undefined) {
      return NextResponse.json(
        { error: "Invalid action. Expected 'like' or 'unlike'." },
        { status: 400 }
      );
    }

    const likeResult = await tryLike();
    if (likeResult === "post_not_found") {
      return NextResponse.json({ error: "Post not found" }, { status: 404 });
    }
    if (likeResult) {
      return NextResponse.json(likeResult, { status: 200 });
    }

    const unlikeResult = await tryUnlike();
    if (unlikeResult === "post_not_found") {
      return NextResponse.json({ error: "Post not found" }, { status: 404 });
    }
    if (unlikeResult) {
      return NextResponse.json(unlikeResult, { status: 200 });
    }

    const user = await User.findById(userId).select("likedPosts").lean();
    if (!user) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }
    const currentPost = await Post.findById(id).select("likes").lean();
    if (!currentPost) {
      return NextResponse.json({ error: "Post not found" }, { status: 404 });
    }
    const hasLikedNow = Array.isArray(user.likedPosts)
      ? user.likedPosts.some((postId: unknown) => String(postId) === id)
      : false;

    return NextResponse.json(
      {
        likes: currentPost.likes,
        hasLiked: hasLikedNow,
        message: hasLikedNow ? "Liked" : "Unliked",
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("Error liking post:", error);
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 }
    );
  }
}
