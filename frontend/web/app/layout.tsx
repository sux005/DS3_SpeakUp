import type { Metadata } from "next";
import { DM_Mono, DM_Sans, Pixelify_Sans } from "next/font/google";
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
      className={`${pixelify.variable} ${dmSans.variable} ${dmMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <script dangerouslySetInnerHTML={{ __html: "try{var d=document.documentElement.dataset;d.theme=localStorage.getItem('speakup-theme')==='dark'?'dark':'light';d.intro=localStorage.getItem('speakup-intro-done')==='1'||localStorage.getItem('speakup-returning')==='1'?'done':'new'}catch{document.documentElement.dataset.theme='light'}" }} />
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
