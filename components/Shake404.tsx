'use client';

import { useEffect, useRef } from 'react';
import { App } from '@/lib/shake404/app';
import '@/lib/shake404/shake404.css';

export interface Shake404Props {
  /** Where the page's "home" links go. */
  home?: string;
}

/**
 * The interactive 404. Everything runs in the browser: the component renders an
 * empty host element and the engine draws into it, so React never owns its DOM.
 * Without JavaScript (or WebGL2) a plain 404 with a home link is shown instead.
 */
export default function Shake404({ home = '/' }: Shake404Props) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const html = document.documentElement;
    const prev = [html.style.overflow, document.body.style.overflow];
    html.style.overflow = document.body.style.overflow = 'hidden';
    let app: App | null = null;
    try {
      app = new App(el, { home });
      if (process.env.NODE_ENV !== 'production') (window as unknown as { shake404?: App }).shake404 = app;
    } catch (err) {
      console.error(err);
      el.classList.add('s404-failed');
    }
    return () => {
      app?.destroy();
      [html.style.overflow, document.body.style.overflow] = prev;
    };
  }, [home]);

  return (
    <>
      <div ref={host} className="s404" />
      <main className="s404-fallback">
        <p>Error 404</p>
        <h1>Page not found</h1>
        <p>The page you asked for doesn&apos;t exist.</p>
        <p>
          <a href={home}>Go to the homepage</a>
        </p>
      </main>
    </>
  );
}
