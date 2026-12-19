import { FilteredCoursesGrid } from "../FilteredCoursesGrid";
import { Container } from "@/app/components/ui/Container";
import { getPublishedSubjectsWithCounts } from "@/lib/courseQueries";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";

export const revalidate = 3600;

export default async function AllCoursesPage() {
  const { subjects } = await getPublishedSubjectsWithCounts();

  return (
    <div className="min-h-screen bg-[#0d0d0d] light:bg-background pt-32 pb-24 transition-colors">
      {/* ── Ambient background orbs ─────────────────────────────────── */}
      <div className="fixed inset-0 pointer-events-none overflow-hidden -z-10">
        <div className="absolute top-1/4 left-1/4 w-[600px] h-[600px] bg-[#E2C6B9]/5 rounded-full blur-[120px]" />
      </div>

      <Container className="max-w-7xl mx-auto">
        <div className="mb-10">
           <Link href="/courses" className="inline-flex items-center gap-2 text-zinc-500 light:text-muted hover:text-white light:hover:text-foreground transition-colors text-sm mb-6 font-medium">
             <ChevronLeft className="w-4 h-4" />
             Back to Overview
           </Link>
           <h1 className="text-4xl md:text-5xl font-black text-white light:text-foreground font-display mb-4">
             All Courses
           </h1>
           <p className="text-zinc-400 light:text-muted text-lg">
             Explore our complete library of computer science subjects. Use the filters to find what you need.
           </p>
        </div>

        <FilteredCoursesGrid courses={subjects} />
      </Container>
    </div>
  );
}
