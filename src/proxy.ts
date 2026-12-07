import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";

const sha256 = (s: string) => createHash("sha256").update(s).digest();

function suppliedPassword(header: string | null): string | null {
  const [scheme, encoded] = header?.split(" ") ?? [];
  if (scheme !== "Basic" || !encoded) return null;
  const decoded = Buffer.from(encoded, "base64").toString();
  const colon = decoded.indexOf(":");
  if (colon === -1) return null;
  return decoded.slice(colon + 1);
}

export function proxy(req: NextRequest) {
  const password = process.env.SENDER_PASSWORD;
  if (!password && process.env.VERCEL) return new NextResponse("SENDER_PASSWORD must be set when deployed", { status: 503 });
  if (!password) return NextResponse.next();
  const supplied = suppliedPassword(req.headers.get("authorization"));
  if (supplied !== null && timingSafeEqual(sha256(supplied), sha256(password))) return NextResponse.next();
  return new NextResponse("Authentication required", { status: 401, headers: { "www-authenticate": 'Basic realm="Tive mock sender"' } });
}

export const config = { matcher: "/((?!_next/static|_next/image|favicon.ico).*)" };
