// The file convention is supported by both the installed Vercel CLI and current builds.
export { default } from './proxy.js';

export const config = {
  matcher: ['/((?!api(?:/|$)|mcp(?:/|$)|assets(?:/|$)|ocr(?:/|$)|fonts(?:/|$)|\\.well-known(?:/|$)).*)'],
};
