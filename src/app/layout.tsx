import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Edge Case — Daily Computer Science Game",
  description: "Seven prompts. One shot at each. How deep can you go?",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
