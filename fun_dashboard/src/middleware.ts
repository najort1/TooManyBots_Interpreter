import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  DASHBOARD_KEY_COOKIE,
  DASHBOARD_KEY_HEADER,
  DASHBOARD_KEY_QUERY,
  extractApiKey,
  getDashboardApiKey,
  isProtectedPath,
  isPublicGamePath,
  isValidApiKey,
} from "@/lib/dashboardAuth";
import { rateLimit } from "@/lib/rateLimit";
import { getHouseRateLimitPolicy } from "@/lib/houseRateLimitPolicy.js";

const RATE_MAX = Number(process.env.FUN_DASHBOARD_RATE_MAX || 60);
const RATE_WINDOW_MS = Number(process.env.FUN_DASHBOARD_RATE_WINDOW_MS || 60_000);
const HOUSE_SESSION_RATE_MAX = Number(process.env.FUN_DASHBOARD_HOUSE_SESSION_RATE_MAX || 20);

function clientIp(req: NextRequest): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "local"
  );
}

function unauthorized(isApi: boolean, reason: string) {
  if (isApi) {
    return NextResponse.json(
      {
        error: "unauthorized",
        reason,
        // não vaza a key; só como autenticar
        hint: `Cookie ${DASHBOARD_KEY_COOKIE} (login no browser) ou header ${DASHBOARD_KEY_HEADER}`,
      },
      { status: 401 }
    );
  }
  // Form de login: key NÃO aparece no HTML (só o user digita)
  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>Fun · Auth</title>
  <style>
    body{font-family:system-ui,sans-serif;background:#fafafa;color:#18181b;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}
    .card{background:#fff;border:1px solid #e4e4e7;border-radius:12px;padding:1.5rem;max-width:22rem;width:90%}
    h1{font-size:1.1rem;margin:0 0 .5rem}
    p{font-size:.85rem;color:#71717a;margin:0 0 1rem;line-height:1.4}
    input{width:100%;box-sizing:border-box;padding:.65rem .75rem;border:1px solid #e4e4e7;border-radius:8px;font-size:.95rem}
    button{margin-top:.75rem;width:100%;padding:.7rem;border:0;border-radius:8px;background:#18181b;color:#fff;font-weight:500;cursor:pointer}
  </style>
</head>
<body>
  <div class="card">
    <h1>Dashboard protegido</h1>
    <p>Informe a API key configurada no servidor (<code style="font-size:.75rem">FUN_DASHBOARD_API_KEY</code>). Ela não fica no frontend.</p>
    <form method="GET">
      <input name="${DASHBOARD_KEY_QUERY}" type="password" placeholder="API key" autocomplete="current-password" required />
      <button type="submit">Entrar</button>
    </form>
    <p style="margin-top:1rem;margin-bottom:0;font-size:.75rem">Rate limit: ${RATE_MAX} req / ${Math.round(RATE_WINDOW_MS / 1000)}s por IP</p>
  </div>
</body>
</html>`;
  return new NextResponse(html, {
    status: 401,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Bloqueio duro antes do rewrite: criação de sala de teste proibida pelo gateway web
  if (pathname === "/api/fun/games/create") {
    return NextResponse.json(
      { ok: false, error: "test_room_creation_forbidden" },
      { status: 403 }
    );
  }

  const publicHouseRoute = pathname === "/casas" || pathname.startsWith("/casas/") || pathname === "/api/fun/houses" || pathname.startsWith("/api/fun/houses/");
  const publicCarRoute = pathname === "/carros" || pathname.startsWith("/carros/") || pathname === "/api/fun/cars" || pathname.startsWith("/api/fun/cars/");
  const publicGameRoute = isPublicGamePath(pathname);
  const publicTokenRoute = publicHouseRoute || publicCarRoute || publicGameRoute;

  if (!isProtectedPath(pathname) && !publicTokenRoute) {
    return NextResponse.next();
  }

  const ip = clientIp(req);
  const housePolicy = getHouseRateLimitPolicy(pathname, req.method);
  if (publicHouseRoute && housePolicy?.bypassGeneric) {
    const res = NextResponse.next();
    res.headers.set("X-RateLimit-Policy", "realtime-session");
    return res;
  }

  const bucket = housePolicy?.bucket || pathname.split("/")[1] || "root";
  const max = bucket === "house-session" ? HOUSE_SESSION_RATE_MAX : RATE_MAX;
  const rl = rateLimit(`dash:${ip}:${bucket}`, {
    windowMs: RATE_WINDOW_MS,
    max,
  });

  if (!rl.ok) {
    const isApi = pathname.startsWith("/api/");
    const headers = {
      "Retry-After": String(Math.ceil((rl.resetAt - Date.now()) / 1000)),
      "X-RateLimit-Limit": String(rl.limit),
      "X-RateLimit-Remaining": "0",
    };
    if (isApi) {
      return NextResponse.json(
        { error: "rate-limit", retryAfterSec: Math.ceil((rl.resetAt - Date.now()) / 1000) },
        { status: 429, headers }
      );
    }
    return new NextResponse("Too Many Requests — aguarde e tente de novo.", {
      status: 429,
      headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  if (publicTokenRoute) {
    const res = NextResponse.next();
    res.headers.set("X-RateLimit-Limit", String(rl.limit));
    res.headers.set("X-RateLimit-Remaining", String(rl.remaining));
    return res;
  }

  const isApi = pathname.startsWith("/api/");

  if (isProtectedPath(pathname) && !getDashboardApiKey()) {
    if (isApi) {
      return NextResponse.json(
        { error: "dashboard-auth-not-configured" },
        { status: 503 }
      );
    }
    const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>Fun · Configuração pendente</title>
  <style>
    body{font-family:system-ui,sans-serif;background:#fafafa;color:#18181b;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}
    .card{background:#fff;border:1px solid #e4e4e7;border-radius:12px;padding:1.5rem;max-width:26rem;width:90%}
    h1{font-size:1.1rem;margin:0 0 .5rem}
    p{font-size:.875rem;color:#52525b;margin:0;line-height:1.5}
    code{font-size:.8rem;background:#f4f4f5;padding:.1rem .35rem;border-radius:4px}
  </style>
</head>
<body>
  <div class="card">
    <h1>Dashboard não configurado</h1>
    <p>Defina a variável de ambiente <code>FUN_DASHBOARD_API_KEY</code> no arquivo <code>.env</code> do servidor para habilitar o acesso autenticado ao dashboard.</p>
  </div>
</body>
</html>`;
    return new NextResponse(html, {
      status: 503,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }

  const key = extractApiKey(req);

  if (!isValidApiKey(key)) {
    return unauthorized(isApi, "missing-or-invalid-api-key");
  }

  // key ok via query → grava cookie e redireciona limpo
  const qKey = req.nextUrl.searchParams.get(DASHBOARD_KEY_QUERY);
  if (qKey && isValidApiKey(qKey.trim()) && !isApi) {
    const clean = req.nextUrl.clone();
    clean.searchParams.delete(DASHBOARD_KEY_QUERY);
    const res = NextResponse.redirect(clean);
    res.cookies.set(DASHBOARD_KEY_COOKIE, qKey.trim(), {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 12, // 12h
    });
    res.headers.set("X-RateLimit-Limit", String(rl.limit));
    res.headers.set("X-RateLimit-Remaining", String(rl.remaining));
    return res;
  }

  const res = NextResponse.next();
  res.headers.set("X-RateLimit-Limit", String(rl.limit));
  res.headers.set("X-RateLimit-Remaining", String(rl.remaining));

  // se autenticou por header/query sem cookie, reforça cookie
  if (key && !req.cookies.get(DASHBOARD_KEY_COOKIE)) {
    res.cookies.set(DASHBOARD_KEY_COOKIE, key, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 12,
    });
  }

  return res;
}

export const config = {
  matcher: [
    "/",
    "/overview/:path*",
    "/ranking/:path*",
    "/casino/:path*",
    "/bolsa",
    "/bolsa/:path*",
    "/casas/:path*",
    // AR-001: /logs (página + JS) estava fora do matcher e era servida sem auth,
    // embora `/api/fun/logs` já respondesse 401. A política vive em
    // `isProtectedPath` (fail-secure) — o matcher só precisa entregar a rota.
    "/logs",
    "/logs/:path*",
    "/economia",
    "/economia/:path*",
    "/desafios",
    "/desafios/:path*",
    "/changelog",
    "/changelog/:path*",
    "/groups/:path*",
    "/settings/:path*",
    "/selfheal/:path*",
    "/llm",
    "/llm/:path*",
    "/persona",
    "/persona/:path*",
    "/modelos",
    "/modelos/:path*",
    "/api/fun/:path*",
  ],
};
