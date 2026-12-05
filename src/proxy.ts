import { NextResponse, type NextRequest } from "next/server";

export function proxy(req: NextRequest) {
  const password = process.env.SENDER_PASSWORD;
  if (!password) return NextResponse.next();
  const [scheme, encoded] = req.headers.get("authorization")?.split(" ") ?? [];
  const supplied = scheme === "Basic" && encoded ? atob(encoded).split(":").slice(1).join(":") : null;
  if (supplied === password) return NextResponse.next();
  return new NextResponse("Authentication required", { status: 401, headers: { "www-authenticate": 'Basic realm="Tive mock sender"' } });
}

export const config = { matcher: "/((?!_next/static|_next/image|favicon.ico).*)" };
