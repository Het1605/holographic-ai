import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

let inflightHealthProbe: Promise<boolean> | null = null;

function isBackendReachable(): Promise<boolean> {
  if (!inflightHealthProbe) {
    inflightHealthProbe = fetch('http://127.0.0.1:8000/api/v1/health', {
      signal: AbortSignal.timeout(250),
    })
      .then((resp) => resp.ok)
      .catch(() => false)
      .finally(() => {
        inflightHealthProbe = null;
      });
  }
  return inflightHealthProbe;
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': decodeURIComponent(new URL('./src', import.meta.url).pathname),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
        bypass: async (req, res) => {
          if (!res || (await isBackendReachable())) {
            return undefined;
          }
          const url = req.url ?? '/';
          if (url.startsWith('/api/v1/health')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                status: 'offline',
                service: 'holo-ai-backend',
                ai_provider: 'mock',
                milestone: 'offline',
              }),
            );
            return url;
          }
          if (url.startsWith('/api/v1/voice/tts/voices')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                available: false,
                provider: 'kokoro-onnx',
                default_voice: 'af_heart',
                voices: [],
              }),
            );
            return url;
          }
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ detail: 'Backend offline (127.0.0.1:8000 not running).' }));
          return url;
        },
      },
      '/ws': {
        target: 'ws://127.0.0.1:8000',
        ws: true,
        bypass: async () => ((await isBackendReachable()) ? undefined : false),
      },
    },
  },
});
