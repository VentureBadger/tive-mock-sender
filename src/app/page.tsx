import { connection } from "next/server";
import { target } from "@/lib/target";
import SenderApp from "./sender-app";

export default async function Page() {
  await connection(); // render per request so the configured target is read at runtime
  const { url, key } = target();
  return <SenderApp targetUrl={url} keyConfigured={key.length > 0} />;
}
