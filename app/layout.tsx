import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Script from "next/script";
import {
  APP_NAME,
  AUTHOR_DISPLAY_NAME,
  AUTHOR_FULL_NAME,
  UPSTREAM_AUTHOR,
  UPSTREAM_URL,
  LINKEDIN_URL,
} from "@/lib/brand";
import { buildLocaleBootScript } from "@/lib/i18n";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const title = `${APP_NAME} — edit videos like you edit text`;
const description =
  "A local-first, AI-powered transcript-based video editor built for Indian languages and Hinglish code-switching. Transcribe locally with WhisperX, cut by deleting words, export with FFmpeg.";
const authorLabel = `${AUTHOR_DISPLAY_NAME} (${AUTHOR_FULL_NAME})`;

export const viewport: Viewport = {
  themeColor: "#111111",
};

export const metadata: Metadata = {
  applicationName: APP_NAME,
  title,
  description,
  // Rescript's original author first: HotScript is an adaptation of it.
  authors: [
    { name: `${UPSTREAM_AUTHOR} and Rescript contributors`, url: UPSTREAM_URL },
    { name: authorLabel, url: LINKEDIN_URL },
  ],
  creator: authorLabel,
  openGraph: {
    type: "website",
    siteName: APP_NAME,
    url: "/",
    title,
    description,
    images: [
      {
        url: "/og.png",
        width: 1200,
        height: 630,
        alt: `${APP_NAME} — local-first transcript-based video editor`,
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
    images: ["/og.png"],
  },
};

/** Apply stored appearance before paint to avoid a light→dark flash. */
const appearanceBootScript = `(function(){try{if(localStorage.getItem("rescript.appearance")==="dark")document.documentElement.classList.add("dark")}catch(e){}})();`;
const localeBootScript = buildLocaleBootScript();

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        <Script
          id="appearance-boot"
          strategy="beforeInteractive"
          dangerouslySetInnerHTML={{ __html: appearanceBootScript }}
        />
        <Script
          id="locale-boot"
          strategy="beforeInteractive"
          dangerouslySetInnerHTML={{ __html: localeBootScript }}
        />
      </head>
      <body className="min-h-full">
        {children}
      </body>
    </html>
  );
}
