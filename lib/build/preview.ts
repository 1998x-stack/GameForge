import gamePolicy from '@/lib/security/game-policy.json';
import { NextResponse } from 'next/server';

/** Keep the opaque origin even when the HTML is opened outside the studio iframe. */
export function previewResponse(html: string) {
  return new NextResponse(html, { headers: {
    'Content-Type': 'text/html',
    'Cache-Control': 'no-cache',
    'X-Frame-Options': 'SAMEORIGIN',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': gamePolicy.contentSecurityPolicy,
  } });
}
