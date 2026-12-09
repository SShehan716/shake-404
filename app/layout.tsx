import type { Metadata, Viewport } from 'next';

export const metadata: Metadata = {
  title: 'Shake 404',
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
