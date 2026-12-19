"use client";

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';

interface FilterProps {
  categories: string[];
  activeCategory: string;
}

export const FilterBar = ({ categories, activeCategory }: FilterProps) => {
    const searchParams = useSearchParams();

    const createQueryString = (name: string, value: string) => {
        const params = new URLSearchParams(searchParams.toString());
        if (value === 'All') {
            params.delete(name);
        } else {
            params.set(name, value);
        }
        return params.toString();
    };

    return (
        <div className="flex flex-wrap items-center gap-4 border-b border-white/10 light:border-border pb-4 mb-10 text-white light:text-foreground">
            <Link
                href={`/blog?${createQueryString('category', 'All')}`}
                className={`px-4 py-2 rounded-full text-sm font-medium transition-all ${
                    activeCategory === 'All' 
                        ? 'bg-accent text-black light:text-accent-foreground' 
                        : 'bg-white/5 light:bg-card text-muted hover:text-white light:hover:text-foreground hover:bg-white/10 light:hover:bg-surface-elevated border border-transparent light:border-border'
                }`}
            >
                All
            </Link>
            {categories.map((cat) => (
                <Link 
                    key={cat}
                    href={`/blog?${createQueryString('category', cat)}`}
                    className={`px-4 py-2 rounded-full text-sm font-medium transition-all ${
                        activeCategory === cat 
                            ? 'bg-accent text-black light:text-accent-foreground' 
                            : 'bg-white/5 light:bg-card text-muted hover:text-white light:hover:text-foreground hover:bg-white/10 light:hover:bg-surface-elevated border border-transparent light:border-border'
                    }`}
                >
                    {cat}
                </Link>
            ))}
        </div>
    );
};

export default FilterBar;
