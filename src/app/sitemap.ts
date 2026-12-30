import type { MetadataRoute } from "next";
import { PUBLIC_PATHS, canonical } from "./site";

export default function sitemap(): MetadataRoute.Sitemap {
  return PUBLIC_PATHS.map((path) => ({ url: canonical(path).canonical }));
}
