import type { MetadataRoute } from "next";
import { SITE_ORIGIN } from "./site";

// Nothing is disallowed: private pages say noindex themselves, and a crawler has to read a page to see that.
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: "/" }, sitemap: `${SITE_ORIGIN}/sitemap.xml` };
}
