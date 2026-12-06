import type { Metadata } from 'next';
import localFont from 'next/font/local';
import Script from 'next/script';
import { cookies } from 'next/headers';
import './globals.css';
import { AuthProvider } from '@/contexts/auth-context';
import { ToastProvider } from '@/contexts/toast-context';
import { NotificationListener } from '@/components/notification-listener';

const geistSans = localFont({
  src: './fonts/GeistVF.woff',
  variable: '--font-geist-sans',
});

const geistMono = localFont({
  src: './fonts/GeistMonoVF.woff',
  variable: '--font-geist-mono',
});

export const metadata: Metadata = {
  title: {
    default: 'Workspace OS',
    template: '%s · Workspace OS',
  },
  description: 'Collaborative workspace platform',
  openGraph: {
    siteName: 'Workspace OS',
    type: 'website',
  },
};

const themeScript = `
  (function() {
    try {
      var theme = localStorage.getItem('theme') || 'dark';
      if (theme === 'system') {
        theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      }
      document.documentElement.classList.remove('dark', 'light');
      document.documentElement.classList.add(theme === 'light' ? 'light' : 'dark');
      document.cookie = 'theme=' + theme + ';path=/;max-age=31536000';
    } catch(e) {}
  })();
`;

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const cookieStore = await cookies();
  const theme = cookieStore.get('theme')?.value;
  const themeClass = theme === 'light' ? 'light' : 'dark';

  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} ${themeClass}`.trim()}
    >
      <body className="min-h-screen bg-surface-950 text-surface-100 antialiased font-sans">
        <Script
          id="theme-script"
          strategy="beforeInteractive"
          dangerouslySetInnerHTML={{ __html: themeScript }}
        />
        <ToastProvider>
          <AuthProvider>
            {children}
            <NotificationListener />
          </AuthProvider>
        </ToastProvider>
      </body>
    </html>
  );
}
