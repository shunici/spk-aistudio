import type { IncomingMessage, ServerResponse } from 'node:http';

const IMGBB_UPLOAD_ENDPOINT = 'https://api.imgbb.com/1/upload';
const MAX_BASE64_LENGTH = 20 * 1024 * 1024;
const MAX_REQUEST_BYTES = 4 * 1024 * 1024;

type VercelLikeReq = IncomingMessage & {
  body?: unknown;
};

function sendJson(res: ServerResponse, statusCode: number, payload: Record<string, unknown>) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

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

async function readJsonBody(req: VercelLikeReq): Promise<Record<string, unknown>> {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') {
      return JSON.parse(req.body || '{}') as Record<string, unknown>;
    }
    if (typeof req.body === 'object') {
      return req.body as Record<string, unknown>;
    }
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_REQUEST_BYTES) {
      throw new Error('Ukuran payload gambar melebihi batas server.');
    }
    chunks.push(buf);
  }

  const rawText = Buffer.concat(chunks).toString('utf8').trim();
  if (!rawText) return {};
  return JSON.parse(rawText) as Record<string, unknown>;
}

export default async function handler(req: VercelLikeReq, res: ServerResponse) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  try {
    const apiKey = process.env.IMGBB_API_KEY;
    if (!apiKey) {
      return sendJson(res, 500, {
        error: 'IMGBB_API_KEY belum diatur di Environment Variables Vercel.',
      });
    }

    const body = await readJsonBody(req);
    const base64Image = extractBase64Image(body?.imageBase64);
    if (!base64Image) {
      return sendJson(res, 400, { error: 'Format gambar tidak valid atau terlalu besar.' });
    }

    const rawName = typeof body?.name === 'string' ? body.name.trim() : '';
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
      return sendJson(res, 502, { error: message });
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

    return sendJson(res, 200, {
      url: normalizedUrl,
      deleteUrl: imgbbData.data.delete_url || '',
    });
  } catch (error) {
    console.error('Vercel upload image error:', error);
    return sendJson(res, 500, { error: 'Terjadi kesalahan saat mengupload gambar.' });
  }
}
