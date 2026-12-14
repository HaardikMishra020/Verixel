import type { ReactNode } from "react";
import "./globals.css";

export const metadata = { title: "Verixel", description: "Document extraction you can check" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="top">
          <strong>Verixel</strong>
          <nav>
            <a href="/">Files</a>
            <span className="soon" title="Phase 2">Review</span>
            <span className="soon" title="Phase 3">Learning</span>
            <span className="soon" title="Phase 0.6 dashboard">Test set</span>
          </nav>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
