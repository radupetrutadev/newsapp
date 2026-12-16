"use client";

import { MinusCircle, RotateCcw } from "lucide-react";
import { categoryName } from "@/lib/categories";
import { useToggle } from "@/lib/store/engagement";
import type { CategorySlug } from "@/lib/types";

export function ReduceTopicButton({ slug }: { slug: CategorySlug }) {
  const [reduced, toggle] = useToggle("reducedTopics", slug);
  const Icon = reduced ? RotateCcw : MinusCircle;
  return (
    <button
      type="button"
      onClick={toggle}
      className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-border-strong px-3 text-[13px] font-semibold hover:bg-surface-hover"
    >
      <Icon className="size-4 shrink-0" />
      {reduced ? `Restore ${categoryName(slug)}` : `Show fewer ${categoryName(slug)} stories`}
    </button>
  );
}
