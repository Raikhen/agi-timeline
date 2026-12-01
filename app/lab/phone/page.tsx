// Lab: the site in a phone-sized frame, for checking the narrow layout on a
// desktop screen.

export default async function PhonePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q : "";
  return (
    <main
      style={{
        minHeight: "100vh",
        display: "grid",
        placeItems: "center",
        background: "#2a2826",
      }}
    >
      <iframe
        src={`/${q ? `?${q}` : ""}`}
        title="Phone preview"
        style={{
          width: 390,
          height: 720,
          border: "8px solid #111",
          borderRadius: 28,
          background: "#fff",
        }}
      />
    </main>
  );
}
