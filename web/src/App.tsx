import { useEffect, useState } from "react";

type Health = "checking" | "ok" | "unreachable";

/** Placeholder shell; the ticket → plan → approve → results flow is built in M4. */
export function App() {
  const [health, setHealth] = useState<Health>("checking");

  useEffect(() => {
    fetch("/api/health")
      .then((res) => setHealth(res.ok ? "ok" : "unreachable"))
      .catch(() => setHealth("unreachable"));
  }, []);

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", maxWidth: 720, margin: "2rem auto" }}>
      <h1>AI Codebase Navigator</h1>
      <p>Server: {health}</p>
    </main>
  );
}
