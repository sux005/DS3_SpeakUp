import type { Metadata } from "next";
import { DM_Mono, DM_Sans, Pixelify_Sans, Silkscreen } from "next/font/google";
import { SiteFooter } from "@/components/Scenery";
import { SiteNav } from "@/components/SiteNav";
import { AuthProvider } from "@/lib/auth";
import { DemoProvider } from "@/lib/demo-store";
import { LiveProvider } from "@/lib/live-store";
import "./globals.css";

// Pixel display face for the wordmark and short headings. Everything people read
// at length (controls, instructions, transcripts, metrics, feedback) stays in DM Sans.
// If the font fails to load, the fallback stack keeps headings legible.
const pixelify = Pixelify_Sans({
  variable: "--font-pixelify",
  subsets: ["latin"],
  fallback: ["ui-monospace", "Menlo", "monospace"],
});

// The home page's title face: its capitals (notably C) stay open and readable at display sizes.
const silkscreen = Silkscreen({
  variable: "--font-silkscreen",
  subsets: ["latin"],
  weight: "400",
  fallback: ["ui-monospace", "Menlo", "monospace"],
});

const dmSans = DM_Sans({
  variable: "--font-dm-sans",
  subsets: ["latin"],
});

const dmMono = DM_Mono({
  variable: "--font-dm-mono",
  subsets: ["latin"],
  weight: "400",
});

export const metadata: Metadata = {
  title: "SpeakUp",
  description: "Practice presentations and get feedback on your delivery.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${pixelify.variable} ${silkscreen.variable} ${dmSans.variable} ${dmMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <script dangerouslySetInnerHTML={{ __html: "try{document.documentElement.dataset.theme=localStorage.getItem('speakup-theme')==='dark'?'dark':'light'}catch{document.documentElement.dataset.theme='light'}" }} />
        <AuthProvider>
          <DemoProvider>
            <LiveProvider>
              <SiteNav />
              {children}
              <SiteFooter />
            </LiveProvider>
          </DemoProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
