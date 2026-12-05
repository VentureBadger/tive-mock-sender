import { connection } from "next/server";
import { target } from "@/lib/target";
import SenderApp from "./sender-app";

export default async function Page() {
  await connection();
  const { url, key, edge } = target();
  return <SenderApp targetUrl={url} keyConfigured={key.length > 0} edgeConfigured={edge !== null} />;
}
