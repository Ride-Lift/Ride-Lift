/**
 * Ride&Lift — Cloudflare Worker Proxy для Gemini API
 *
 * Розгортання:
 * 1. Створіть Worker у Cloudflare Dashboard (Workers & Pages → Create Worker).
 * 2. Вставте цей код і натисніть Deploy.
 * 3. У налаштуваннях Worker: Settings → Variables and Secrets → додайте Secret:
 *      GEMINI_API_KEY = <ваш спільний дефолтний ключ Gemini API>
 * 4. Скопіюйте URL Worker-а у константу GEMINI_PROXY_URL в app.js.
 *
 * Пріоритет ключа:
 * - Якщо клієнт передав заголовок `x-gemini-api-key`, використовується він (персональний ключ).
 * - Інакше використовується спільний дефолтний ключ із `env.GEMINI_API_KEY`.
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-gemini-api-key',
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Method Not Allowed' }, 405);
    }

    const userKey = (request.headers.get('x-gemini-api-key') || '').trim();
    const apiKey = userKey || (env.GEMINI_API_KEY || '').trim();
    if (!apiKey) {
      return jsonResponse({ error: 'Server GEMINI_API_KEY is not configured' }, 500);
    }

    try {
      const body = await request.json();
      const imageBase64 = String(body?.imageBase64 || '').trim();
      const mimeType = String(body?.mimeType || 'image/jpeg');
      const model = String(body?.model || 'gemini-2.5-flash').replace(/[^a-zA-Z0-9._-]/g, '');
      const prompt = String(body?.prompt || 'Оціни страву та КБЖУ у JSON.');
      const responseSchema = body?.responseSchema;

      if (!imageBase64) {
        return jsonResponse({ error: 'Missing imageBase64' }, 400);
      }

      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const geminiRes = await fetch(geminiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            parts: [
              { text: prompt },
              { inline_data: { mime_type: mimeType, data: imageBase64 } },
            ],
          }],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: 'application/json',
            ...(responseSchema ? { responseSchema } : {}),
          },
        }),
      });

      const data = await geminiRes.json().catch(() => null);
      if (!geminiRes.ok) {
        return jsonResponse({ error: data?.error?.message || 'Gemini upstream error' }, geminiRes.status);
      }

      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const cleanJson = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
      const parsed = JSON.parse(cleanJson);
      return jsonResponse(parsed, 200);
    } catch {
      return jsonResponse({ error: 'Invalid request or upstream response' }, 502);
    }
  },
};
