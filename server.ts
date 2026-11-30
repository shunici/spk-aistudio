import 'dotenv/config';
import express from 'express';
import { createServer as createHttpServer } from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const IMGBB_UPLOAD_ENDPOINT = 'https://api.imgbb.com/1/upload';
const MAX_BASE64_LENGTH = 20 * 1024 * 1024; // ~15MB binary

function extractBase64Image(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > MAX_BASE64_LENGTH) return null;

  let base64Part = trimmed;
  if (trimmed.startsWith('data:')) {
    const match = trimmed.match(/^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,([A-Za-z0-9+/=]+)$/i);
    if (!match) return null;
    base64Part = match[1];
  } else if (!/^[A-Za-z0-9+/=]+$/.test(trimmed)) {
    return null;
  }

  return base64Part.length > 0 ? base64Part : null;
}

async function startServer() {
  const app = express();
  const httpServer = createHttpServer(app);
  const port = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '25mb' }));

  app.post('/api/upload-image', async (req, res) => {
    try {
      const apiKey = process.env.IMGBB_API_KEY;
      if (!apiKey) {
        return res.status(500).json({
          error: 'IMGBB_API_KEY belum diatur di environment server (Settings -> Secrets).',
        });
      }

      const base64Image = extractBase64Image(req.body?.imageBase64);
      if (!base64Image) {
        return res.status(400).json({ error: 'Format gambar tidak valid atau terlalu besar.' });
      }

      const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const safeName = rawName
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 120);

      const formBody = new URLSearchParams();
      formBody.append('key', apiKey);
      formBody.append('image', base64Image);
      if (safeName) {
        formBody.append('name', safeName);
      }

      const imgbbResponse = await fetch(IMGBB_UPLOAD_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: formBody.toString(),
      });

      const imgbbData = await imgbbResponse.json();
      if (!imgbbResponse.ok || !imgbbData?.success || !imgbbData?.data?.url) {
        const message = imgbbData?.error?.message || 'Upload ke ImgBB gagal.';
        return res.status(502).json({ error: message });
      }

      const rawUploadedUrl = imgbbData.data.display_url || imgbbData.data.url;
      let normalizedUrl = rawUploadedUrl;
      try {
        const parsed = new URL(rawUploadedUrl);
        if (parsed.hostname.toLowerCase() === 'i.ibb.co') {
          parsed.hostname = 'i.ibb.co.com';
        }
        normalizedUrl = parsed.href;
      } catch {
        // Keep raw URL if parsing fails
      }

      return res.json({
        url: normalizedUrl,
        deleteUrl: imgbbData.data.delete_url || '',
      });
    } catch (error) {
      console.error('Upload image error:', error);
      return res.status(500).json({ error: 'Terjadi kesalahan saat mengupload gambar.' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const isHmrDisabled = process.env.DISABLE_HMR === 'true';
    if (isHmrDisabled) {
      app.get('/@vite/client', (_req, res) => {
        res
          .type('application/javascript')
          .send(
            'export const createHotContext = () => ({ accept() {}, dispose() {}, prune() {}, invalidate() {}, on() {}, off() {}, send() {}, data: {} }); export function injectQuery(url) { return url; } export function updateStyle() {} export function removeStyle() {}'
          );
      });
    }
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: isHmrDisabled ? false : { server: httpServer },
        ws: isHmrDisabled ? false : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${port}`);
  });
}

startServer();
