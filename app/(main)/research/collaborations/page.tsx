import dbConnect from "@/lib/db";
import Collaboration from "@/models/Collaboration";
import CollaborationsGallery from "./CollaborationsGallery";
import User from "@/models/User";

export const metadata = {
  title: "Student Collaborations | CSwithBS Research",
  description: "Showcasing collaborative research work from our talented students.",
};

export const revalidate = 3600; // Edge-cache for 1 hour (revalidated on edits)

export default async function CollaborationsGalleryPage() {
  let data: Array<Record<string, unknown>> = [];
  if (process.env.SKIP_DB_STATIC_PARAMS !== "true") {
    await dbConnect();

    // Need to register User model to populate
    if (typeof User === "undefined") {
      // Should be initialized by dbConnect or import
    }

    data = await Collaboration.find({ status: "published" })
      .populate("student", "name image username")
      .sort({ createdAt: -1 })
      .lean();
  }
    
  // Format for client
  const serializedData = data.map((item: any) => ({
    ...item,
    _id: item._id.toString(),
    coAuthors: Array.isArray(item.coAuthors)
      ? item.coAuthors.map((id: any) => id?.toString?.() ?? String(id))
      : [],
    student: item.student ? {
      _id: item.student._id.toString(),
      name: item.student.name,
      image: item.student.image,
      username: item.student.username || item.student.name.replace(/\s+/g, "").toLowerCase()
    } : null,
    createdAt: item.createdAt?.toISOString(),
    updatedAt: item.updatedAt?.toISOString(),
  }));

  return <CollaborationsGallery initialData={serializedData} />;
}
