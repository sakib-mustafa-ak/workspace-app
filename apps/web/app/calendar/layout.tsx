"use client";

import { AuthenticatedLayout } from "@/components/authenticated-layout";

export default function CalendarLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return <AuthenticatedLayout>{children}</AuthenticatedLayout>;
}
