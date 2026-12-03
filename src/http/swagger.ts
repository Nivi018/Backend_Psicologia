import { readFile } from 'node:fs/promises';
import type { OpenAPIHono } from '@hono/zod-openapi';

export function mountSwagger(app: OpenAPIHono, apiPrefix: string) {
  const path = `${apiPrefix}/docs`;
  const assets = [
    ['swagger-ui.css', 'text/css; charset=utf-8'],
    ['swagger-ui-bundle.js', 'text/javascript; charset=utf-8'],
    ['favicon-32x32.png', 'image/png'],
  ] as const;

  for (const [name, contentType] of assets) {
    const asset = new URL(import.meta.resolve(`swagger-ui-dist/${name}`));
    app.get(`${path}/${name}`, async () => new Response(await readFile(asset), {
      headers: { 'Content-Type': contentType, 'X-Content-Type-Options': 'nosniff' },
    }));
  }

  app.get(`${path}/init.js`, (c) => c.body(`
    SwaggerUIBundle({
      url: ${JSON.stringify(`${apiPrefix}/openapi.json`)},
      dom_id: '#swagger-ui',
      deepLinking: true,
      docExpansion: 'list',
      withCredentials: true,
      persistAuthorization: false,
      queryConfigEnabled: false,
      validatorUrl: null
    });
  `, 200, { 'Content-Type': 'text/javascript; charset=utf-8' }));

  app.get(path, (c) => {
    c.header('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    c.header('Referrer-Policy', 'no-referrer');
    return c.html(`<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>API de Psicología — Swagger UI</title>
    <link rel="icon" href="${path}/favicon-32x32.png">
    <link rel="stylesheet" href="${path}/swagger-ui.css">
    <script src="${path}/swagger-ui-bundle.js" defer></script>
    <script src="${path}/init.js" defer></script>
  </head>
  <body>
    <div id="swagger-ui"></div>
  </body>
</html>`);
  });
}
