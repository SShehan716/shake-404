import type { Metadata, Viewport } from 'next';

// Absolute URL of the deployed site (e.g. https://you.github.io/repo), for link previews.
const site = process.env.SITE_URL;

export const metadata: Metadata = {
  title: 'Shake 404',
  description: 'A 404 page you can shake: real particle water, sand and cloth react to the window moving.',
  ...(site && {
    metadataBase: new URL(site),
    openGraph: { images: '/og.png' },
    twitter: { card: 'summary_large_image', images: '/og.png' },
  }),
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, background: '#15171c' }} suppressHydrationWarning>{children}</body>
    </html>
  );
}
