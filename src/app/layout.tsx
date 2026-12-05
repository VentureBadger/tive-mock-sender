import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Tive Mock Sender",
  description: "Generates Tive webhook payloads and sends them to the PAXAFE integration API.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
