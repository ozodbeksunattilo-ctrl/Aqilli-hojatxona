import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { port: 5173 },
  // The Vercel ↔ Supabase integration provides NEXT_PUBLIC_SUPABASE_URL / _ANON_KEY (public values).
  envPrefix: ['VITE_', 'NEXT_PUBLIC_'],
  // Chunking is left to Rollup: admin pages are lazy-loaded, so the charting
  // library is only downloaded by the pages that render charts.
});
