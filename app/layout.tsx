import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({ variable: "--font-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000"),
  title: "viscodec — See compression happen",
  description: "A step-by-step visual laboratory for libx265 and HEVC.",
  openGraph: { title: "viscodec — See compression happen", description: "A step-by-step visual laboratory for libx265 and HEVC.", images: [{ url: "/og.png", width: 1729, height: 910 }] },
  twitter: { card: "summary_large_image", title: "viscodec — See compression happen", description: "A step-by-step visual laboratory for libx265 and HEVC.", images: ["/og.png"] },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body className={`${geistSans.variable} ${geistMono.variable}`}>{children}</body></html>;
}
