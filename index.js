const Router = require("./router");

const Env = {
  STRAVA_ID: globalThis.STRAVA_ID,
  STRAVA_SESSION: globalThis.STRAVA_SESSION,
  STRAVA_CF_COOKIES: globalThis.STRAVA_CF_COOKIES,
  TILE_CACHE_SECS: +TILE_CACHE_SECS || 0,
  ALLOWED_ORIGINS: (globalThis.ALLOWED_ORIGINS || "*").split(","),
};

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

addEventListener("fetch", (event) => {
  event.respondWith(handleRequest(event));
});

async function handleRequest(event) {
  try {
    let response = await caches.default.match(event.request.url);

    if (!response) {
      const r = new Router();
      r.get("/(personal|global)/.*", (req) =>
        handleTileProxyRequest(req, event),
      );
      r.get("/", () => handleIndexRequest());

      response = await r.route(event.request);

      if (Env.TILE_CACHE_SECS > 0 && response.status === 200) {
        response = new Response(response.body, response);
        response.headers.append(
          "Cache-Control",
          `maxage=${Env.TILE_CACHE_SECS}`,
        );
        event.waitUntil(
          caches.default.put(event.request.url, response.clone()),
        );
      }
    }

    return response;
  } catch (err) {
    return new Response(`err in request handler: ${err}`, { status: 500 });
  }
}

function handleIndexRequest() {
  return new Response(`\
Global Heatmap
       256px: /global/:color/:activity/{z}/{x}/{y}@small.png
       512px: /global/:color/:activity/{z}/{x}/{y}.png
      1024px: /global/:color/:activity/{z}/{x}/{y}@2x.png

      colors: mobileblue, orange, hot, blue, bluered, purple, gray
  activities: all, ride, winter, run, water, ...
`);
}

async function getCloudFrontCookies() {
  if (Env.STRAVA_CF_COOKIES && Env.STRAVA_CF_COOKIES.trim().length > 0) {
    return Env.STRAVA_CF_COOKIES.trim();
  }
  throw new Error("Missing STRAVA_CF_COOKIES secret in GitHub");
}

const PERSONAL_MAP_URL =
  "https://personal-heatmaps-external.strava.com/" +
  "tiles/{strava_id}/{color}/{z}/{x}/{y}{res}.png" +
  "?filter_type={activity}&include_everyone=true" +
  "&include_followers_only=true&respect_privacy_zones=true";

const GLOBAL_MAP_URL =
  "https://content-a.strava.com/" +
  "identified/globalheat/{activity}/{color}/{z}/{x}/{y}{res}.png?v=19{qs}";

async function handleTileProxyRequest(request, event) {
  const url = new URL(request.url);

  const match = url.pathname.match(
    new RegExp(
      "(personal|global)/(\\w+)/(\\w+)/(\\d+)/(\\d+)/(\\d+)(@small|@2x)?.png",
    ),
  );
  if (match === null) {
    return new Response(
      "invalid url, expected: /kind/color/activity/z/x/y.png",
      {
        status: 400,
      },
    );
  }

  const origin = request.headers.get("origin");
  if (!Env.ALLOWED_ORIGINS.includes("*")) {
    if (origin !== null && !Env.ALLOWED_ORIGINS.includes(origin)) {
      return new Response("Origin not allowed", { status: 403 });
    }
  }

  const [_, kind, color, activity, z, x, y, res] = match;
  const data = {
    strava_id: Env.STRAVA_ID,
    color,
    activity,
    x,
    y,
    z,
    res: res === "@small" ? "" : res || "",
    qs: res === "@small" ? "&px=256" : "",
  };

  const baseUrl = kind === "personal" ? PERSONAL_MAP_URL : GLOBAL_MAP_URL;
  const proxyUrl = baseUrl.replace(/\{(\w+)\}/g, (_, key) => data[key]);

  let cookies = await getCloudFrontCookies();

  if (kind === "personal") {
    cookies += `; _strava4_session=${Env.STRAVA_SESSION}`;
  }

  const proxiedRequest = new Request(proxyUrl, {
    method: "GET",
    headers: new Headers({
      Cookie: cookies,
      "User-Agent": BROWSER_UA,
      Referer: "https://www.strava.com/",
    }),
  });

  let response = await fetch(proxiedRequest);
  response = new Response(await response.arrayBuffer(), response);

  if (origin) {
    response.headers.append("Access-Control-Allow-Origin", origin);
  }

  return response;
}
