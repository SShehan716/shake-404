import type { Metadata } from 'next';
import Shake404 from '@/components/Shake404';

export const metadata: Metadata = {
  title: 'Page not found (404)',
  description: 'This page could not be found. Shake the window: the 404 is floating in real water, sand or cloth.',
  robots: { index: false },
};

/** Next.js renders this for every URL that doesn't match a route (and as 404.html in a static export). */
export default function NotFound() {
  return <Shake404 home="/" />;
}
