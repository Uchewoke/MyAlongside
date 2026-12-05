import type { MetadataRoute } from 'next';

// Everything stays crawlable except the private CRM, which also has its own
// password gate and noindex headers.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: '*', allow: '/', disallow: ['/crm'] }],
  };
}
