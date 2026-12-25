import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Meetu — One-to-One Video",
  description: "Reliable one-to-one real-time video communication.",
  referrer: "no-referrer",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-[#0b0b0c] text-zinc-100 antialiased selection:bg-white/20 selection:text-white">
        {children}
      </body>
    </html>
  );
}
