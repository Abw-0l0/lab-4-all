import type { Metadata } from "next";
import EventLoopLab from "@/components/EventLoopLab";

export const metadata: Metadata = {
  title: "Event loop",
  description: "Write JavaScript, press Run, and watch every call move through the call stack, Web APIs, the microtask queue and the macrotask queue.",
};

export default function EventLoopPage() {
  return <EventLoopLab />;
}
