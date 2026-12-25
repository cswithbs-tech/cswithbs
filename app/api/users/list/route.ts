import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import User from "@/models/User";

export async function GET(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);

    if (!session || !session.user || !session.user.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    await dbConnect();
    
    const currentUser = await User.findOne({ email: session.user.email });
    const isAdminUser =
      currentUser?.roles?.includes("ADMIN") ||
      currentUser?.roles?.includes("SUPER_ADMIN");
    const isWriterUser = currentUser?.roles?.includes("WRITER");

    if (!currentUser || (!isAdminUser && !isWriterUser)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    // Writers only receive safe public display fields (no emails/role maps)
    const projection = isAdminUser
      ? "_id name email image roles"
      : "_id name image";
    const users = await User.find({})
      .select(projection)
      .sort({ name: 1 })
      .limit(500)
      .lean();
      
    // NextAuth uses id or _id inconsistently on the frontend sometimes, so we ensure both exist
    const formattedUsers = users.map(user => ({
      ...user,
      id: user._id.toString(),
    }));

    return NextResponse.json(formattedUsers, { status: 200 });
  } catch (error: any) {
    console.error("Error fetching users list:", error);
    return NextResponse.json(
      { error: "Failed to fetch users list" },
      { status: 500 }
    );
  }
}
