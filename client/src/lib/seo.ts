export function getSiteUrl(): URL {
  const configuredUrl = process.env.SITE_URL?.trim();
  if (!configuredUrl) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("SITE_URL must be set to the public frontend origin in production.");
    }
    return new URL("http://localhost:3000");
  }

  let url: URL;
  try {
    url = new URL(configuredUrl);
  } catch {
    throw new Error("SITE_URL must be an absolute URL, such as https://smalltown.example.");
  }

  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("SITE_URL must be an http(s) origin without a path, query, or fragment.");
  }

  return new URL(url.origin);
}
