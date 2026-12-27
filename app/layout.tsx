import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "SolTape",
  description:
    "8-agent Solana DEX trading automation cockpit powered by live DexScreener feeds, Jupiter quotes, and Gemini scoring.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <head>
        <meta property="og:title" content="SolTape" />
        <meta property="og:image" content="/og.jpg" />
        <meta property="og:image:type" content="image/jpeg" />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta name="twitter:card" content="summary_large_image" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="bg-[#070a0c] text-[#f3f6f8] antialiased">{children}</body>
    </html>
  );
}
