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
    <html lang="en">
      <body className="min-h-screen bg-slate-50 text-slate-950 antialiased">
        {children}
      </body>
    </html>
  );
}
