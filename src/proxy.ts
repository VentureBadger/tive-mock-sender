import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";

const DEFAULT_USERNAME = "paxafe";

function sameText(a: string, b: string) {
  const hashA = createHash("sha256").update(a).digest();
  const hashB = createHash("sha256").update(b).digest();
  return timingSafeEqual(hashA, hashB);
}

function suppliedCredentials(header: string | null): { username: string; password: string } | null {
  if (!header) return null;
  const [scheme, encoded] = header.split(" ");
  if (scheme !== "Basic" || !encoded) return null;
  const decoded = Buffer.from(encoded, "base64").toString();
  const colon = decoded.indexOf(":");
  if (colon === -1) return null;
  return { username: decoded.slice(0, colon), password: decoded.slice(colon + 1) };
}

export function proxy(req: NextRequest) {
  const password = process.env.SENDER_PASSWORD;
  if (!password && process.env.VERCEL) return new NextResponse("SENDER_PASSWORD must be set when deployed", { status: 503 });
  if (!password) return NextResponse.next();
  const username = process.env.SENDER_USERNAME ?? DEFAULT_USERNAME;
  const supplied = suppliedCredentials(req.headers.get("authorization"));
  if (supplied) {
    const userMatches = sameText(supplied.username, username);
    const passwordMatches = sameText(supplied.password, password);
    if (userMatches && passwordMatches) return NextResponse.next();
  }
  return new NextResponse("Authentication required", { status: 401, headers: { "www-authenticate": 'Basic realm="Tive mock sender"' } });
}

export const config = { matcher: "/((?!_next/static|_next/image|favicon.ico).*)" };
