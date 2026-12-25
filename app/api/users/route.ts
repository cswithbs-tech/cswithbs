import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import User from "@/models/User";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import bcrypt from "bcryptjs";
import { escapeRegex } from "@/lib/security";
import { isAdmin, isSuperAdmin, isValidAppRole } from "@/lib/authz";

const ALLOWED_SORT_FIELDS = new Set(["name", "email", "createdAt", "updatedAt"]);
const MAX_PAGE_LIMIT = 100;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function GET(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    const sessionUser = session?.user as { roles?: unknown; role?: unknown } | undefined;

    if (!session || !isAdmin(sessionUser)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const rawPage = Number.parseInt(searchParams.get("page") || "1", 10);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;

    const rawLimit = searchParams.get("limit");
    const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 10;
    const limit =
      Number.isFinite(parsedLimit) && parsedLimit >= 1
        ? Math.min(parsedLimit, MAX_PAGE_LIMIT)
        : 10;

    const rolesParam = searchParams.get("roles") || searchParams.get("role");
    const requestedSort =
      searchParams.get("sortBy") || (rolesParam ? "name" : "createdAt");
    const sortBy = ALLOWED_SORT_FIELDS.has(requestedSort)
      ? requestedSort
      : "createdAt";

    const orderParam = searchParams.get("order");
    const order: 1 | -1 =
      orderParam === "asc" ? 1 : orderParam === "desc" ? -1 : sortBy === "name" ? 1 : -1;

    await dbConnect();

    const dbQuery: Record<string, unknown> = {};
    if (rolesParam) {
      const rolesArray = rolesParam
        .split(",")
        .map((r) => r.trim().slice(0, 24))
        .filter(Boolean);
      if (rolesArray.length > 0) {
        const rolesRegex = rolesArray.map(
          (r) => new RegExp(`^${escapeRegex(r)}$`, "i"),
        );
        dbQuery.$or = [
          { roles: { $in: rolesRegex } },
          { role: { $in: rolesRegex } },
        ];
      }
    }

    const search = searchParams.get("search") || searchParams.get("query");
    if (search) {
      const searchRegex = new RegExp(escapeRegex(search.slice(0, 100)), "i");
      const searchCondition = [{ name: searchRegex }, { email: searchRegex }];
      if (dbQuery.$or) {
        dbQuery.$and = [{ $or: dbQuery.$or }, { $or: searchCondition }];
        delete dbQuery.$or;
      } else {
        dbQuery.$or = searchCondition;
      }
    }

    const [totalUsers, users] = await Promise.all([
      User.countDocuments(dbQuery),
      User.find(dbQuery, "-password")
        .sort({ [sortBy]: order })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
    ]);

    const totalPages = Math.max(1, Math.ceil(totalUsers / limit));

    return NextResponse.json({
      users,
      totalPages,
      currentPage: page,
      totalUsers,
    });
  } catch (error) {
    console.error("GET /api/users failed:", error);
    return NextResponse.json(
      { error: "Failed to fetch users" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    const sessionUser = session?.user as { roles?: unknown; role?: unknown } | undefined;

    if (!session || !isAdmin(sessionUser)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    const email =
      typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body?.password === "string" ? body.password : "";
    const title = typeof body?.title === "string" ? body.title.trim().slice(0, 120) : "";
    const bio = typeof body?.bio === "string" ? body.bio.trim().slice(0, 500) : "";

    if (!name || !email || !password) {
      return NextResponse.json(
        { error: "Missing required fields" },
        { status: 400 },
      );
    }

    if (!EMAIL_REGEX.test(email)) {
      return NextResponse.json(
        { error: "Please provide a valid email address" },
        { status: 400 },
      );
    }

    if (password.length < 8) {
      return NextResponse.json(
        { error: "Password must be at least 8 characters long" },
        { status: 400 },
      );
    }

    await dbConnect();

    const existingUser = await User.findOne({ email }).select("_id").lean();
    if (existingUser) {
      return NextResponse.json(
        { error: "Email already exists" },
        { status: 409 },
      );
    }

    const rawRoles: string[] = Array.isArray(body?.roles)
      ? body.roles.map((r: unknown) => String(r).trim().toUpperCase())
      : [];
    const targetRoles = rawRoles.filter(isValidAppRole);

    if (
      !isSuperAdmin(sessionUser) &&
      targetRoles.some((r) => r === "ADMIN" || r === "SUPER_ADMIN")
    ) {
      return NextResponse.json(
        { error: "Admins cannot create other Admins" },
        { status: 403 },
      );
    }

    const finalRoles = targetRoles.length > 0 ? Array.from(new Set(targetRoles)) : ["USER"];
    const isPremium = finalRoles.includes("PREMIUM");

    const hashedPassword = await bcrypt.hash(password, 10);

    const newUser = await User.create({
      name,
      email,
      password: hashedPassword,
      roles: finalRoles,
      isPremium,
      title,
      bio,
      image: `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=random`,
    });

    const userObj = newUser.toObject();
    delete userObj.password;

    return NextResponse.json(userObj, { status: 201 });
  } catch (error) {
    console.error("POST /api/users failed:", error);
    return NextResponse.json(
      { error: "Failed to create user" },
      { status: 500 },
    );
  }
}
