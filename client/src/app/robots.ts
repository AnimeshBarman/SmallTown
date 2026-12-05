import type { MetadataRoute } from "next";
import { getSiteUrl } from "@/lib/seo";

export default function robots(): MetadataRoute.Robots {
  const siteUrl = getSiteUrl();

  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: [
        "/api/",
        "/account",
        "/admin",
        "/feedback",
        "/login",
        "/properties/new",
        "/properties/*/edit",
      ],
    },
    sitemap: new URL("/sitemap.xml", siteUrl).toString(),
  };
}
