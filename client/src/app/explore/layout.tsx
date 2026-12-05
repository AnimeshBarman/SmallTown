import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Explore local rooms and homes",
  description: "Browse rooms, PGs and homes available in Cooch Behar.",
  alternates: {
    canonical: "/explore",
  },
};

export default function ExploreLayout({ children }: { children: ReactNode }) {
  return children;
}
