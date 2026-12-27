import mongoose from 'mongoose';
import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import User from '@/models/User';
import Post from '@/models/Post';
import Category from '@/models/Category';
import Collaboration from '@/models/Collaboration';
import Notification from '@/models/Notification';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { cleanupDeletedUserData } from '@/lib/userCleanup';

// GET Public User Profile
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
        return NextResponse.json({ error: 'Invalid user ID' }, { status: 400 });
    }
    await dbConnect();

    // Fetch only safe public profile fields (exclude email, password, notification IDs, etc.)
    const user = await User.findById(id)
      .select('name username image bannerImage bio title qualification occupation degree university location socialLinks articleSignature roles isPremium createdAt')
      .lean();
    
    if (!user) {
        return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    // Fetch Authored Posts
    const posts = await Post.find({ 
        author: user._id, 
        status: 'published' 
    })
    .sort({ createdAt: -1 })
    .limit(10)
    .populate({ path: "category", model: Category, select: "name" })
    .lean();

    // Fetch Collaborations
    const collaborations = await Collaboration.find({
        student: user._id,
        status: 'published'
    })
    .sort({ createdAt: -1 })
    .lean();

    return NextResponse.json({
        ...user,
        _id: user._id.toString(),
        posts: posts.map(p => ({
            ...p,
            _id: p._id.toString(),
            createdAt: p.createdAt.toISOString(),
            category: p.category?.name || "Uncategorized" // Flatten object to string
        })),
        collaborations: collaborations.map(c => ({
            ...c,
            _id: c._id.toString(),
            createdAt: c.createdAt.toISOString()
        }))
    });
  } catch (error: any) {
    return NextResponse.json({ error: 'Failed to fetch user' }, { status: 500 });
  }
}

// DELETE User
// DELETE User
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getServerSession(authOptions);
    const currentUserRoles = (session?.user as any)?.roles || [];
    const hasAdminRights = Array.isArray(currentUserRoles) 
       ? currentUserRoles.some((r: string) => ['SUPER_ADMIN', 'ADMIN', 'super_admin', 'admin'].includes(r))
       : ['SUPER_ADMIN', 'ADMIN', 'super_admin', 'admin'].includes(currentUserRoles);
    const currentUserId = (session?.user as any)?.id;

    if (!session || !hasAdminRights) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    const { id } = await params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
        return NextResponse.json({ error: 'Invalid user ID' }, { status: 400 });
    }

    // Prevent self-deletion
    if (id === currentUserId) {
        return NextResponse.json({ error: 'Cannot delete yourself' }, { status: 400 });
    }

    await dbConnect();
    const targetUser = await User.findById(id);

    if (!targetUser) {
        return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    // Role-based deletion logic
    const isSuperAdmin = Array.isArray(currentUserRoles) 
       ? currentUserRoles.some((r: string) => ['SUPER_ADMIN', 'super_admin'].includes(r))
       : ['SUPER_ADMIN', 'super_admin'].includes(currentUserRoles);

    if (!isSuperAdmin) {
        // Admins cannot delete other Admins or Super Admins
        if (targetUser.roles?.some((r: string) => ['ADMIN', 'SUPER_ADMIN', 'admin', 'super_admin'].includes(r))) {
            return NextResponse.json({ error: 'Unauthorized: Cannot delete a superior or peer' }, { status: 403 });
        }
    }
    
    // Super Admins can delete anyone (except themselves, handled above)

    // Run cleanup FIRST so any transient failure leaves the user record intact and retryable
    await cleanupDeletedUserData(id);
    await User.findByIdAndDelete(id);

    return NextResponse.json({ message: 'User deleted successfully' });
  } catch (error) {
    console.error('DELETE /api/users/[id] failed:', error);
    return NextResponse.json({ error: 'Failed to delete user' }, { status: 500 });
  }
}

// UPDATE User Role
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
    try {
      const session = await getServerSession(authOptions);
      const currentUserRoles = (session?.user as any)?.roles || [];
      const hasAdminRights = Array.isArray(currentUserRoles) 
         ? currentUserRoles.some((r: string) => ['SUPER_ADMIN', 'ADMIN', 'super_admin', 'admin'].includes(r))
         : ['super_admin', 'admin'].includes(currentUserRoles);

      if (!session || !hasAdminRights) {
          return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
      }
  
      const { id } = await params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
        return NextResponse.json({ error: 'Invalid user ID' }, { status: 400 });
    }
      const body = await req.json();
      const { roles: newRoles, isPremium, isCourseRestricted } = body;
      
      const updateOps: Record<string, Record<string, unknown>> = {};
      const setData: Record<string, unknown> = {};

      if (newRoles !== undefined) {
        const validRoles = ['USER', 'PREMIUM', 'ADMIN', 'WRITER', 'SUPER_ADMIN'];
        if (
          !Array.isArray(newRoles) ||
          !newRoles.every((r) => typeof r === 'string' && validRoles.includes(r.toUpperCase()))
        ) {
            return NextResponse.json({ error: 'Invalid roles' }, { status: 400 });
        }
        setData.roles = Array.from(new Set(newRoles.map((r: string) => r.toUpperCase())));
      }

      if (isPremium !== undefined) {
          setData.isPremium = Boolean(isPremium);
          setData.premiumExpiryDate = null;
      }

      if (isCourseRestricted !== undefined) {
          setData.isCourseRestricted = Boolean(isCourseRestricted);
      }

      if (Object.keys(setData).length === 0) {
          return NextResponse.json({ error: 'No update data provided' }, { status: 400 });
      }

      await dbConnect();
      
      // Fetch target user to check their current rank
      const targetUser = await User.findById(id);
      if (!targetUser) return NextResponse.json({ error: 'User not found' }, { status: 404 });

      // Keep roles.PREMIUM in sync with isPremium so revoking/granting access works everywhere
      if (isPremium !== undefined) {
        const baseRoles: string[] = Array.isArray(setData.roles)
          ? [...(setData.roles as string[])]
          : Array.isArray(targetUser.roles)
            ? [...targetUser.roles]
            : ['USER'];

        const withoutPremium = baseRoles.filter((r) => r !== 'PREMIUM');
        if (Boolean(isPremium)) {
          setData.roles = Array.from(new Set([...withoutPremium, 'PREMIUM']));
        } else {
          setData.roles = withoutPremium.length > 0 ? withoutPremium : ['USER'];
        }
      } else if (newRoles !== undefined && targetUser.isPremium) {
        const nextRoles = setData.roles as string[];
        if (!nextRoles.includes('PREMIUM')) {
          setData.roles = [...nextRoles, 'PREMIUM'];
        }
      }

      updateOps.$set = setData;

      // LOGIC MATRIX:
      // Super Admin: Can do anything.
      // Admin: 
      //    - Can set role to 'user' or 'writer'.
      //    - CANNOT set role to 'admin' or 'super_admin'.
      //    - CANNOT modify a target who is currently 'admin' or 'super_admin'.

      const isCurrentUserAdminOnly = !currentUserRoles.some((r: string) => ['SUPER_ADMIN', 'super_admin'].includes(r));
      const targetRolesUpper = Array.isArray(targetUser.roles)
        ? targetUser.roles.map((r: string) => String(r).toUpperCase())
        : [];
      const currentUserId = String((session.user as { id?: string })?.id || '');
      const isSelf = currentUserId !== '' && currentUserId === String(targetUser._id);

      if (isCurrentUserAdminOnly) {
          // 1. Prevent modifying a superior or peer ADMIN/SUPER_ADMIN on ANY field (roles, isPremium, restrictions)
          if (targetRolesUpper.some((r: string) => ['ADMIN', 'SUPER_ADMIN'].includes(r)) && !isSelf) {
              return NextResponse.json({ error: 'Unauthorized: Cannot modify a superior or peer' }, { status: 403 });
          }
          // 2. Prevent promoting self or others to ADMIN/SUPER_ADMIN
          if (
              newRoles !== undefined &&
              newRoles.some((r: string) => ['ADMIN', 'SUPER_ADMIN'].includes(String(r).toUpperCase()))
          ) {
              return NextResponse.json({ error: 'Unauthorized: Admins cannot create other Admins' }, { status: 403 });
          }
          // 3. Prevent ADMIN from granting/revoking their own isPremium or changing their own roles
          if (isSelf && (newRoles !== undefined || isPremium !== undefined || isCourseRestricted !== undefined)) {
              return NextResponse.json({ error: 'Unauthorized: Cannot modify your own roles or access level' }, { status: 403 });
          }
      }

      const updatedUser = await User.findByIdAndUpdate(id, updateOps, { new: true }).select('-password');

      // Notify user if WRITER role was added
      if (
          newRoles && 
          newRoles.includes('WRITER') && 
          (!targetUser.roles || !targetUser.roles.includes('WRITER'))
      ) {
          try {
              await Notification.create({
                  type: 'PERSONAL',
                  recipient: targetUser._id,
                  title: 'Writer Access Granted! 🎉',
                  message: 'Congratulations! You now have access to the Writers Hub. You can start writing and submitting articles for review.',
                  link: '/writers-hub/dashboard'
              });
          } catch (notifErr) {
              console.error("Failed to send writer access notification:", notifErr);
          }
      }
  
      return NextResponse.json({ message: 'User updated successfully', user: updatedUser });
    } catch (error) {
      console.error('PATCH /api/users/[id] failed:', error);
      return NextResponse.json({ error: 'Failed to update user' }, { status: 500 });
    }
  }
