import { createApp } from '../server/app.js';

// Vercel serves the built frontend via its CDN; this function owns only the API.
export default createApp({ serveClient: false });
