import type { ReactNode } from "react";
import "./globals.css";
import { SessionBadge } from "./session";

export const metadata = { title: "Verixel", description: "Document extraction you can check" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="top">
          <a href="/" className="brand">Verixel</a>
          <nav>
            <a href="/">Documents</a>
            <span className="soon" title="Phase 3">Learning</span>
            <span className="soon" title="Test-set dashboard">Test set</span>
          </nav>
          <span className="spacer" />
          <SessionBadge />
        </header>
        {children}
      </body>
    </html>
  );
}
