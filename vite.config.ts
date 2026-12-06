import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';

// Modes:
//   default        — Tauri dev server on :1420 (`npm run dev`, used by `tauri dev`)
//   `--mode web`   — browser dev server on :5173 with debug panel on by default
//   `--mode https` — same, over HTTPS + LAN so other devices can use the microphone (getUserMedia needs a secure context)
export default defineConfig(({ mode }) => {
  const web = mode === 'web' || mode === 'https';
  return {
    plugins: [react(), ...(mode === 'https' ? [basicSsl()] : [])],
    clearScreen: false,
    // Relative asset paths so the static build works from any sub-path (GitHub Pages, intranet folders, file servers).
    base: './',
    server: web
      ? { port: 5173, strictPort: false, host: mode === 'https' }
      : { port: 1420, strictPort: true },
    preview: { port: 4173, strictPort: true },
    envPrefix: ['VITE_', 'TAURI_'],
    define: { __PTE_WEB_DEV__: JSON.stringify(web) },
    build: { target: 'safari15', outDir: 'dist', sourcemap: true },
    test: { globals: true, environment: 'node' },
  };
});
