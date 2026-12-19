import Image from "next/image";
import Link from "next/link";
import { Button } from "./ui/Button";

interface BlogPost {
  slug: string;
  title: string;
  excerpt: string;
  date: string;
  createdAt?: string; // ISO String
  category: string;
  imageUrl: string;
  likes: number;
  views: number;
}

export const BlogCard = ({ post }: { post: BlogPost }) => {
  // Check if post is less than 7 days old
  const isNew = post.createdAt 
    ? (new Date().getTime() - new Date(post.createdAt).getTime()) / (1000 * 60 * 60 * 24) <= 7
    : false;

  return (
    <div className="group flex flex-col overflow-hidden rounded-2xl bg-card border border-white/5 light:border-border light:shadow-sm transition-all hover:border-accent/30 hover:shadow-lg hover:shadow-accent/5 max-w-full min-w-0 relative">
      {/* NEW Badge */}
      {isNew && (
        <div className="absolute top-0 right-0 z-20">
          <div className="bg-accent text-black light:text-accent-foreground text-[10px] font-black px-3 py-1 tracking-wider uppercase rounded-bl-xl shadow-[0_0_15px_rgba(var(--color-accent),0.5)] flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-black light:bg-accent-foreground animate-pulse" /> NEW
          </div>
        </div>
      )}
      
      {/* Image Container */}
      <div className="relative h-48 w-full overflow-hidden">
        {post.imageUrl ? (
          <Image
            src={post.imageUrl}
            alt={post.title}
            fill
            className="object-cover transition-transform duration-500 group-hover:scale-105"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-zinc-800 to-zinc-900 light:from-[#F2ECE2] light:to-[#E7DEC9] flex items-center justify-center">
            <svg
              className="w-12 h-12 text-zinc-700 light:text-muted group-hover:text-zinc-600 transition-colors"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1}
                d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
              />
            </svg>
          </div>
        )}
        <div className="absolute top-4 left-4 rounded-full bg-black/60 light:bg-card/90 px-3 py-1 text-xs font-medium text-white light:text-foreground backdrop-blur-md border border-white/10 light:border-border z-10">
          {post.category}
        </div>
      </div>

      {/* Content */}
      <div className="flex flex-1 flex-col p-6">
        <div className="flex items-center gap-3 text-xs text-muted mb-3">
          <span>{post.date}</span>
          <span className="h-1 w-1 rounded-full bg-accent"></span>
          <span>{post.views} views</span>
        </div>

        <h3 className="mb-3 text-xl font-bold leading-tight text-white light:text-foreground group-hover:text-accent transition-colors line-clamp-2">
          <Link href={`/blog/${post.slug}`} title={post.title}>{post.title}</Link>
        </h3>

        <p className="mb-6 line-clamp-2 text-sm text-muted">{post.excerpt}</p>

        <div className="mt-auto flex items-center justify-between border-t border-white/5 light:border-border pt-4">
          <div className="flex items-center gap-2 text-sm text-muted">
            <button className="flex items-center gap-1 hover:text-white light:hover:text-foreground transition-colors">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
                strokeWidth={1.5}
                stroke="currentColor"
                className="w-4 h-4"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M21 8.25c0-2.485-2.099-4.5-4.688-4.5-1.935 0-3.597 1.126-4.312 2.733-.715-1.607-2.377-2.733-4.313-2.733C5.1 3.75 3 5.765 3 8.25c0 7.22 9 12 9 12s9-4.78 9-12Z"
                />
              </svg>
              {post.likes}
            </button>
          </div>

          <Link
            href={`/blog/${post.slug}`}
            className="flex items-center gap-1 text-sm font-medium text-accent hover:underline"
          >
            Read More
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={2}
              stroke="currentColor"
              className="w-3 h-3"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3"
              />
            </svg>
          </Link>
        </div>
      </div>
    </div>
  );
};
