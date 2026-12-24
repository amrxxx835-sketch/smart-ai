const CHAT_MODEL = "@cf/google/gemma-4-26b-a4b-it";
const IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";
const FIREBASE_PROJECT_ID = "smart-ai-e41e0";
const FIREBASE_JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

let cachedKeys = null;
let cachedUntil = 0;

function decodePart(part) {
  let value = part.replace(/-/g, "+").replace(/_/g, "/");
  value += "=".repeat((4 - value.length % 4) % 4);
  return JSON.parse(new TextDecoder().decode(
    Uint8Array.from(atob(value), c => c.charCodeAt(0))
  ));
}

async function getKeys(refresh = false) {
  if (!refresh && cachedKeys && Date.now() < cachedUntil) return cachedKeys;
  const response = await fetch(FIREBASE_JWKS_URL);
  if (!response.ok) throw new Error("تعذر تحميل مفاتيح Firebase.");
  const data = await response.json();
  if (!Array.isArray(data.keys)) throw new Error("مفاتيح Firebase غير صالحة.");
  cachedKeys = data.keys;
  const cache = response.headers.get("Cache-Control") || "";
  const match = cache.match(/max-age=(\d+)/i);
  cachedUntil = Date.now() + (match ? Math.min(Number(match[1]), 86400) : 3600) * 1000;
  return cachedKeys;
}

async function verifyFirebaseToken(token) {
  if (typeof token !== "string" || token.length > 8192) throw new Error("رمز الدخول غير صالح.");
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("رمز الدخول غير صالح.");
  const header = decodePart(parts[0]);
  const payload = decodePart(parts[1]);
  const now = Math.floor(Date.now() / 1000);

  if (header.alg !== "RS256" || !header.kid ||
      payload.aud !== FIREBASE_PROJECT_ID ||
      payload.iss !== "https://securetoken.google.com/" + FIREBASE_PROJECT_ID ||
      typeof payload.sub !== "string" || !payload.sub ||
      !Number.isFinite(payload.exp) || !Number.isFinite(payload.iat) ||
      payload.exp <= now || payload.iat > now + 60) {
    throw new Error("تسجيل الدخول منتهي أو غير صالح.");
  }

  let keys = await getKeys();
  let jwk = keys.find(k => k.kid === header.kid && k.kty === "RSA" && k.alg === "RS256");
  if (!jwk) {
    keys = await getKeys(true);
    jwk = keys.find(k => k.kid === header.kid && k.kty === "RSA" && k.alg === "RS256");
  }
  if (!jwk) throw new Error("مفتاح التحقق غير موجود.");

  const publicKey = await crypto.subtle.importKey(
    "jwk", jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false, ["verify"]
  );

  let signaturePart = parts[2].replace(/-/g, "+").replace(/_/g, "/");
  signaturePart += "=".repeat((4 - signaturePart.length % 4) % 4);
  const signature = Uint8Array.from(atob(signaturePart), c => c.charCodeAt(0));

  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    publicKey,
    signature,
    new TextEncoder().encode(parts[0] + "." + parts[1])
  );
  if (!valid) throw new Error("تعذر التحقق من تسجيل الدخول.");
  return payload;
}

function extractText(result, depth = 0) {
  if (depth > 8 || result == null) return "";
  if (typeof result === "string") return result.trim();
  if (Array.isArray(result)) {
    for (const item of result) {
      const value = extractText(item, depth + 1);
      if (value) return value;
    }
    return "";
  }
  if (typeof result !== "object") return "";

  // Workers AI models can return different response envelopes.
  // OpenAI-compatible chat response: choices[0].message.content
  if (Array.isArray(result.choices)) {
    for (const choice of result.choices) {
      const messageText = extractText(choice && choice.message, depth + 1);
      if (messageText) return messageText;
      const choiceText = extractText(choice && choice.text, depth + 1);
      if (choiceText) return choiceText;
    }
  }

  const preferredKeys = [
    "response", "output_text", "generated_text", "generatedText",
    "text", "content", "message", "output", "completion",
    "answer", "final", "result", "data"
  ];
  for (const key of preferredKeys) {
    if (key in result) {
      const value = extractText(result[key], depth + 1);
      if (value) return value;
    }
  }

  // Handle content blocks such as { type: "text", text: "..." }.
  if (typeof result.text === "string") return result.text.trim();
  return "";
}

function cleanPrompt(value) {
  return String(value || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^Prompt:\s*/i, "")
    .trim()
    .slice(0, 1800);
}

export default {
  async fetch(request, env) {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization"
    };

    const json = (data, status = 200) => new Response(JSON.stringify(data), {
      status,
      headers: { ...cors, "Content-Type": "application/json; charset=UTF-8" }
    });

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    if (request.method === "GET") {
      return json({
        success: true,
        status: "ok",
        app: "Smart AI",
        videoMode: "arabic-presenter",
        videoEnabled: Boolean(env.VIDEO_ACCESS_CODE)
      });
    }

    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

    try {
      let body;
      try {
        body = await request.json();
      } catch (_) {
        return json({ error: "صيغة الطلب غير صحيحة." }, 400);
      }

      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return json({ error: "الطلب غير صحيح." }, 400);
      }

      if (!env.AI || typeof env.AI.run !== "function") {
        return json({ error: "خدمة الذكاء الاصطناعي غير متصلة. راجع AI Binding." }, 500);
      }

      if (body.action === "video_generate") {
        if (!env.VIDEO_ACCESS_CODE) {
          return json({ error: "ميزة الفيديو غير مفعلة. راجع Secret VIDEO_ACCESS_CODE." }, 503);
        }

        const auth = request.headers.get("Authorization") || "";
        const match = auth.match(/^Bearer\s+(.+)$/i);
        if (!match) return json({ error: "يجب تسجيل الدخول أولاً." }, 401);

        try {
          await verifyFirebaseToken(match[1]);
        } catch (error) {
          return json({ error: "تعذر التحقق من حسابك.", details: error.message }, 401);
        }

        if (typeof body.prompt !== "string" || !body.prompt.trim()) {
          return json({ error: "اكتب موضوع الشرح أولاً." }, 400);
        }
        const topic = body.prompt.trim().slice(0, 1200);

        try {
          let englishTopic = "";
          try {
            const translated = await env.AI.run(CHAT_MODEL, {
              messages: [
                { role: "system", content: "Translate this topic into a clear detailed English visual description for educational illustrations. Return only the description." },
                { role: "user", content: topic }
              ],
              max_completion_tokens: 300,
              chat_template_kwargs: { enable_thinking: false }
            });
            englishTopic = cleanPrompt(extractText(translated));
          } catch (error) {
            console.error("VIDEO_TRANSLATION_ERROR", error.message);
          }
          if (!englishTopic) englishTopic = topic;

          const shotPlans = [
            "Wide educational establishing shot showing the overall subject and setting.",
            "Medium explanatory shot focusing on the main process or key concept.",
            "Detailed close-up educational illustration highlighting important parts."
          ];

          const scenes = [];
          for (let i = 0; i < shotPlans.length; i++) {
            const imagePrompt = [
              "Educational visual about: " + englishTopic,
              shotPlans[i],
              "Photorealistic, clear, cinematic lighting, consistent subject and color style.",
              "Wide 16:9 composition. Leave clean space on the right for a presenter.",
              "No text, no labels, no logo, no watermark."
            ].join(" ");

            const imageResult = await env.AI.run(IMAGE_MODEL, {
              prompt: imagePrompt.slice(0, 2040),
              steps: 4
            });

            if (!imageResult || typeof imageResult.image !== "string" || !imageResult.image) {
              throw new Error("تعذر إنشاء الصورة التوضيحية رقم " + (i + 1));
            }
            scenes.push("data:image/jpeg;base64," + imageResult.image);
          }

          return json({ success: true, scenes, mode: "arabic-presenter" });
        } catch (error) {
          console.error("PRESENTER_SCENES_ERROR", error.message);
          const message = String(error.message || "");
          if (/quota|neuron|daily.limit|limit exceeded/i.test(message)) {
            return json({
              error: "انتهت الحصة المجانية اليومية.",
              details: "انتظر إعادة ضبط الحصة اليومية ثم حاول مرة أخرى."
            }, 429);
          }
          return json({ error: "تعذر تجهيز الصور التوضيحية.", details: message }, 502);
        }
      }

      if (body.action === "video_create" || body.action === "video_status") {
        return json({ error: "مسار الفيديو القديم متوقف." }, 410);
      }

      if (body.action === "image") {
        if (typeof body.prompt !== "string" || !body.prompt.trim()) {
          return json({ error: "اكتب وصف الصورة أولاً." }, 400);
        }

        const sourcePrompt = body.prompt.trim().slice(0, 2048);
        let prompt = sourcePrompt;
        try {
          const translated = await env.AI.run(CHAT_MODEL, {
            messages: [
              { role: "system", content: "Translate the image description into clear English. Return only the English prompt." },
              { role: "user", content: sourcePrompt }
            ],
            max_completion_tokens: 500,
            chat_template_kwargs: { enable_thinking: false }
          });
          prompt = cleanPrompt(extractText(translated)) || sourcePrompt;
        } catch (error) {
          console.error("IMAGE_TRANSLATION_ERROR", error.message);
        }

        const imageResult = await env.AI.run(IMAGE_MODEL, {
          prompt: prompt.slice(0, 2048),
          steps: 4
        });
        if (!imageResult || !imageResult.image) {
          return json({ error: "خدمة الصور لم تُرجع صورة صالحة." }, 502);
        }
        return json({ success: true, image: "data:image/jpeg;base64," + imageResult.image });
      }

      if (body.action === "chat") {
        if (typeof body.message !== "string" || !body.message.trim()) {
          return json({ error: "اكتب رسالتك أولاً." }, 400);
        }

        const history = Array.isArray(body.history)
          ? body.history.filter(item =>
              item &&
              ["user", "assistant"].includes(item.role) &&
              typeof item.content === "string"
            ).slice(-10)
          : [];

        const result = await env.AI.run(CHAT_MODEL, {
          messages: [
            {
              role: "system",
              content: "أنت Smart AI، مساعد ذكي تتحدث العربية بوضوح. اشرح للمبتدئين خطوة بخطوة، وساعد في الدراسة والبرمجة والتكنولوجيا والأمن السيبراني الأخلاقي."
            },
            ...history,
            { role: "user", content: body.message.trim() }
          ],
          max_completion_tokens: 800,
          chat_template_kwargs: { enable_thinking: false }
        });

        const reply = extractText(result);
        if (!reply) return json({ error: "النموذج لم يرجع نصاً صالحاً." }, 502);
        return json({ success: true, reply });
      }

      return json({ error: "الطلب غير معروف." }, 400);

    } catch (error) {
      console.error("SMART_AI_SERVER_ERROR", error.message);
      return json({
        error: "حدث خطأ في الخادم.",
        details: error.message || "خطأ غير معروف."
      }, 500);
    }
  }
};
