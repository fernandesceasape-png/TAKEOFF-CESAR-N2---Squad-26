import type { Metadata } from "next";
import { themeScript } from "@/lib/theme";
import "./globals.css";

export const metadata: Metadata = {
  title:       "LogiTwin",
  description: "Rastreamento logístico em tempo real com dados SAP",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    // O script muda a classe do <html> antes do React; a diferença é esperada.
    <html lang="pt-BR" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="bg-slate-100 dark:bg-navy-950 text-slate-800 min-h-screen">
        {children}
      </body>
    </html>
  );
}