import type { NextConfig } from 'next';

/**
 * `output: 'export'` builds a static site into out/, including out/404.html from
 * app/not-found.tsx, so it can be hosted anywhere (GitHub Pages, Netlify, nginx).
 * In an existing Next.js app that runs a server, you don't need this: copy the
 * component and app/not-found.tsx and Next serves it for every unknown URL.
 */
const config: NextConfig = {
  output: 'export',
  // GitHub Pages project sites live under /<repo>/: the workflow sets NEXT_BASE_PATH
  basePath: process.env.NEXT_BASE_PATH || '',
  reactStrictMode: true,
  poweredByHeader: false,
};

export default config;
