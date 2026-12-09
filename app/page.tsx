import type { Metadata } from 'next';
import Shake404 from '@/components/Shake404';

export const metadata: Metadata = {
  title: 'Shake 404 · demo',
  description: 'A 404 page you can shake. Try any missing URL, or switch scenes here.',
};

/** The demo: the same experience as the 404 page, at the site root. */
export default function Home() {
  return <Shake404 home="/" />;
}
