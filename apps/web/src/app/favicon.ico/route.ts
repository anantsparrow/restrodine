/** Browsers ask for /favicon.ico on their own; hand them the app icon. */
export function GET(req: Request) {
  return Response.redirect(new URL("/app-icon/192", req.url), 308);
}
