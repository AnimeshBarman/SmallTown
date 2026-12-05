import type { MetadataRoute } from "next";
import { getSiteUrl } from "@/lib/seo";

const publicPages = ["/", "/explore", "/about", "/help", "/safety"];

export default function sitemap(): MetadataRoute.Sitemap {
  const siteUrl = getSiteUrl();

  return publicPages.map((path) => ({
    url: new URL(path, siteUrl).toString(),
  }));
}
